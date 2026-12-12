import { IEditorServices } from '@jupyterlab/codeeditor';
import { PathExt } from '@jupyterlab/coreutils';
import { INotebookContent } from '@jupyterlab/nbformat';
import {
  IRenderMimeRegistry,
  RenderMimeRegistry
} from '@jupyterlab/rendermime';
import { Contents } from '@jupyterlab/services';
import {
  ITranslator,
  nullTranslator,
  TranslationBundle
} from '@jupyterlab/translation';
import { Message } from '@lumino/messaging';
import { Panel, Widget } from '@lumino/widgets';
// The root of the package also has the plugins of jupyterlab-diff.
import { NotebookDiffWidget } from 'jupyterlab-diff/lib/notebook';
import 'jupyterlab-diff/style/notebook.css';
import { Git } from '../../tokens';

/**
 * Diff callback to be registered for notebook files.
 *
 * The browser computes the diff: the server only sends the two versions.
 */
export const createBrowserNotebookDiff = async ({
  model,
  renderMime,
  editorServices,
  contents,
  toolbar,
  translator
}: Git.Diff.IFactoryOptions & {
  renderMime: IRenderMimeRegistry;
  editorServices: IEditorServices;
  contents?: Contents.IManager;
}): Promise<BrowserNotebookDiff> => {
  const diffWidget = new BrowserNotebookDiff({
    model,
    renderMime,
    editorServices,
    contents,
    translator
  });
  await diffWidget.refresh();

  // The diff tab can close during the load.
  if (toolbar && !toolbar.isDisposed) {
    toolbar.addItem(
      'versions',
      Private.diffVersions(model.reference.label, model.challenger.label)
    );

    const trans = (translator ?? nullTranslator).load('jupyterlab_git');
    const checkbox = document.createElement('input');
    const label = document.createElement('label');
    checkbox.className = 'jp-git-diff-hide-unchanged';
    checkbox.type = 'checkbox';
    checkbox.checked = diffWidget.areUnchangedCellsHidden;
    label.appendChild(checkbox);
    label.appendChild(document.createElement('span')).textContent = trans.__(
      'Hide unchanged cells'
    );
    toolbar.addItem('hideUnchanged', new Widget({ node: label }));

    checkbox.onchange = () => {
      diffWidget.areUnchangedCellsHidden = checkbox.checked;
    };
    label.onclick = event => {
      // Give the focus back after a click with the pointer, so that the
      // keyboard scrolls the diff. A click from the keyboard has no detail.
      if (event.detail > 0) {
        diffWidget.activate();
      }
    };
  }

  return diffWidget;
};

/**
 * Notebook diff widget that shows the changes in a read-only notebook.
 */
export class BrowserNotebookDiff extends Panel implements Git.Diff.IDiffWidget {
  constructor(options: BrowserNotebookDiff.IOptions) {
    super();
    this._model = options.model;
    // The relative links and images are relative to the notebook file.
    this._renderMime = options.contents
      ? options.renderMime.clone({
          resolver: new RenderMimeRegistry.UrlResolver({
            path: PathExt.join(
              options.model.repositoryPath ?? '',
              options.model.filename
            ),
            contents: options.contents
          })
        })
      : options.renderMime;
    this._editorServices = options.editorServices;
    this._translator = options.translator ?? nullTranslator;
    this._trans = this._translator.load('jupyterlab_git');

    this.addClass('jp-git-diff-root');
    this.addClass('jp-git-BrowserNotebookDiff');
  }

  /**
   * Whether the unchanged cells are hidden or not
   */
  get areUnchangedCellsHidden(): boolean {
    return this._areUnchangedCellsHidden;
  }
  set areUnchangedCellsHidden(v: boolean) {
    this._areUnchangedCellsHidden = v;
    if (this._diffWidget) {
      this._diffWidget.hideUnchanged = v;
    }
  }

  /**
   * Diff model
   */
  get model(): Git.Diff.IModel {
    return this._model;
  }

  /**
   * This widget does not resolve merge conflicts.
   */
  get isFileResolved(): boolean {
    return false;
  }

  /**
   * This widget does not resolve merge conflicts.
   */
  getResolvedFile(): Promise<Partial<Contents.IModel>> {
    return Promise.reject(
      new Error(this._trans.__('This diff cannot resolve merge conflicts.'))
    );
  }

  /**
   * Refresh diff
   *
   * Note: Update the content and recompute the diff
   */
  async refresh(): Promise<void> {
    try {
      const [reference, challenger] = await Promise.all([
        this._model.reference.content(),
        this._model.challenger.content()
      ]);
      if (this.isDisposed) {
        return;
      }
      const originalNotebook = Private.parseNotebook(reference);
      const newNotebook = Private.parseNotebook(challenger);

      if (this._diffWidget) {
        this._diffWidget.setNotebooks(originalNotebook, newNotebook, true);
        return;
      }

      while (this.widgets.length > 0) {
        this.widgets[0].dispose();
      }
      this._diffWidget = new NotebookDiffWidget({
        originalNotebook,
        newNotebook,
        rendermime: this._renderMime,
        editorServices: this._editorServices,
        hideUnchanged: this._areUnchangedCellsHidden,
        translator: this._translator
      });
      this.addWidget(this._diffWidget);
    } catch (reason) {
      this.showError(reason as Error);
    }
  }

  /**
   * Give the keyboard focus to the notebook
   */
  protected onActivateRequest(msg: Message): void {
    this._diffWidget?.activate();
  }

  /**
   * Display an error instead of the file diff
   *
   * @param error Error object
   */
  protected showError(error: Error): void {
    if (this.isDisposed) {
      return;
    }
    console.error(this._trans.__('Failed to load file diff.'), error);

    while (this.widgets.length > 0) {
      this.widgets[0].dispose();
    }
    this._diffWidget = null;

    const node = document.createElement('p');
    node.className = 'jp-git-diff-error';
    node.appendChild(document.createElement('span')).textContent =
      this._trans.__('Error Loading Notebook Diff:');
    const message = node.appendChild(document.createElement('span'));
    message.className = 'jp-git-diff-error-message';
    message.textContent = error.message || String(error);
    this.addWidget(new Widget({ node }));
  }

  protected _areUnchangedCellsHidden = true;
  protected _diffWidget: NotebookDiffWidget | null = null;
  protected _editorServices: IEditorServices;
  protected _model: Git.Diff.IModel;
  protected _renderMime: IRenderMimeRegistry;
  protected _trans: TranslationBundle;
  protected _translator: ITranslator;
}

/**
 * A namespace for `BrowserNotebookDiff` statics.
 */
export namespace BrowserNotebookDiff {
  /**
   * Options to create a `BrowserNotebookDiff`.
   */
  export interface IOptions {
    /**
     * Diff model
     */
    model: Git.Diff.IModel;
    /**
     * Rendermime registry for the outputs and the Markdown cells
     */
    renderMime: IRenderMimeRegistry;
    /**
     * Services to create the cell editors
     */
    editorServices: IEditorServices;
    /**
     * Contents manager to resolve the relative links of the notebook
     */
    contents?: Contents.IManager;
    /**
     * Application translator object
     */
    translator?: ITranslator;
  }
}

namespace Private {
  /**
   * Parse the content of a notebook file.
   *
   * @returns The notebook, or null for a file that does not exist
   */
  export function parseNotebook(content: string): INotebookContent | null {
    return content.trim() ? JSON.parse(content) : null;
  }

  /**
   * Create a toolbar item with the labels of the two versions.
   */
  export function diffVersions(
    referenceLabel?: string,
    challengerLabel?: string
  ): Widget {
    const node = document.createElement('div');
    node.className = 'jp-git-diff-versions';
    const addLabel = (side: string, text: string): void => {
      const label = node.appendChild(document.createElement('span'));
      label.className = `jp-git-diff-versions-label jp-git-diff-versions-${side}`;
      label.textContent = shortLabel(text);
      label.title = text;
    };
    // The first commit of a file has no reference.
    if (referenceLabel) {
      addLabel('reference', referenceLabel);
    }
    if (referenceLabel && challengerLabel) {
      const arrow = node.appendChild(document.createElement('span'));
      arrow.className = 'jp-git-diff-versions-arrow';
      arrow.textContent = '\u2192';
    }
    if (challengerLabel) {
      addLabel('challenger', challengerLabel);
    }
    return new Widget({ node });
  }

  /**
   * Get a short text for a label: the toolbar has no space for a full commit
   * hash or for the folders of a renamed file.
   */
  function shortLabel(label: string): string {
    return /^[0-9a-f]{40}$/.test(label)
      ? label.slice(0, 7)
      : label.replace(/^.*\/(?=[^/]* \([^/]*\)$)/, '');
  }
}
