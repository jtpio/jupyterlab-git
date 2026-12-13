import { IEditorServices } from '@jupyterlab/codeeditor';
import {
  IEditorExtensionRegistry,
  IEditorLanguageRegistry
} from '@jupyterlab/codemirror';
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
import {
  addDiffToolbarItems,
  DiffLayout,
  FileDiffWidget
} from 'jupyterlab-diff/lib/file';
import { NotebookDiffWidget } from 'jupyterlab-diff/lib/notebook';
import 'jupyterlab-diff/style/file.css';
import 'jupyterlab-diff/style/notebook.css';
import { Git } from '../../tokens';

/**
 * Diff callback for the notebooks and the text files.
 *
 * The browser computes the diff: the server only sends the two versions.
 */
export async function createBrowserDiff(
  options: Git.Diff.IFactoryOptions &
    BrowserDiff.IOptions & {
      onLayoutChange?: (layout: DiffLayout) => void;
    }
): Promise<BrowserDiff> {
  const widget = new BrowserDiff(options);
  await widget.refresh();

  const { model, toolbar } = options;
  // The diff tab can close during the load.
  if (toolbar && !toolbar.isDisposed) {
    toolbar.addItem(
      'versions',
      Private.diffVersions(model.reference.label, model.challenger.label)
    );
    addDiffToolbarItems(toolbar, widget.diffWidget, {
      unit: options.kind === 'notebook' ? 'cells' : 'lines',
      translator: options.translator,
      onLayoutChange: options.onLayoutChange
    });
  }
  return widget;
}

/**
 * Diff widget that shows the changes of a notebook or of a text file in
 * read-only views of jupyterlab-diff.
 */
export class BrowserDiff extends Panel implements Git.Diff.IDiffWidget {
  /**
   * Create the diff widget at once, so that the toolbar always has a target.
   */
  constructor(options: BrowserDiff.IOptions) {
    super();
    this.addClass('jp-git-BrowserDiff');
    this._model = options.model;
    const translator = options.translator ?? nullTranslator;
    this._trans = translator.load('jupyterlab_git');

    const { editorServices, editorExtensions, languages, diffLayout } = options;
    if (options.kind === 'text') {
      this._diffWidget = new FileDiffWidget({
        originalSource: '',
        newSource: '',
        mimeType: editorServices.mimeTypeService.getMimeTypeByFilePath(
          options.model.filename
        ),
        editorExtensions,
        languages,
        diffLayout,
        hideUnchanged: true,
        translator
      });
    } else {
      this._diffWidget = new NotebookDiffWidget({
        originalNotebook: null,
        newNotebook: null,
        rendermime: Private.notebookRenderMime(options),
        editorServices,
        editorExtensions,
        languages,
        diffLayout,
        hideUnchanged: true,
        translator
      });
    }
    this.addWidget(this._diffWidget);
  }

  /**
   * The jupyterlab-diff widget that shows the diff
   */
  get diffWidget(): FileDiffWidget | NotebookDiffWidget {
    return this._diffWidget;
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
      if (this._diffWidget instanceof FileDiffWidget) {
        this._diffWidget.setSources(reference, challenger);
      } else {
        this._diffWidget.setNotebooks(
          Private.parseNotebook(reference),
          Private.parseNotebook(challenger),
          true
        );
      }
      this._error?.dispose();
      this._error = null;
      this._diffWidget.show();
    } catch (reason) {
      this.showError(reason as Error);
    }
  }

  /**
   * Give the keyboard focus to the diff
   */
  protected onActivateRequest(msg: Message): void {
    this._diffWidget.activate();
  }

  /**
   * Display an error instead of the diff
   *
   * @param error Error object
   */
  protected showError(error: Error): void {
    if (this.isDisposed) {
      return;
    }
    console.error(this._trans.__('Failed to load file diff.'), error);

    this._diffWidget.hide();
    this._error?.dispose();
    const node = document.createElement('p');
    node.className = 'jp-git-diff-error';
    node.appendChild(document.createElement('span')).textContent =
      this._diffWidget instanceof NotebookDiffWidget
        ? this._trans.__('Error Loading Notebook Diff:')
        : this._trans.__('Error Loading File Diff:');
    const message = node.appendChild(document.createElement('span'));
    message.className = 'jp-git-diff-error-message';
    message.textContent = error.message || String(error);
    this._error = new Widget({ node });
    this.addWidget(this._error);
  }

  protected _diffWidget: FileDiffWidget | NotebookDiffWidget;
  protected _error: Widget | null = null;
  protected _model: Git.Diff.IModel;
  protected _trans: TranslationBundle;
}

/**
 * A namespace for `BrowserDiff` statics.
 */
export namespace BrowserDiff {
  /**
   * Options to create a `BrowserDiff`.
   */
  export interface IOptions {
    /**
     * Kind of the file
     */
    kind: 'notebook' | 'text';
    /**
     * Diff model
     */
    model: Git.Diff.IModel;
    /**
     * Rendermime registry for the outputs and the Markdown cells
     */
    renderMime: IRenderMimeRegistry;
    /**
     * Services to create the cell editors and to find the MIME type of a file
     */
    editorServices: IEditorServices;
    /**
     * Registry of the editor extensions
     */
    editorExtensions: IEditorExtensionRegistry;
    /**
     * Registry of the editor languages
     */
    languages: IEditorLanguageRegistry;
    /**
     * Contents manager to resolve the relative links of the notebook
     */
    contents?: Contents.IManager;
    /**
     * Layout of the diff
     */
    diffLayout: DiffLayout;
    /**
     * Application translator object
     */
    translator?: ITranslator;
  }
}

namespace Private {
  /**
   * Get the rendermime registry of a notebook diff: the relative links and
   * images are relative to the notebook file.
   */
  export function notebookRenderMime(
    options: BrowserDiff.IOptions
  ): IRenderMimeRegistry {
    const { contents, model, renderMime } = options;
    return contents
      ? renderMime.clone({
          resolver: new RenderMimeRegistry.UrlResolver({
            path: PathExt.join(model.repositoryPath ?? '', model.filename),
            contents
          })
        })
      : renderMime;
  }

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
    const addLabel = (text: string): void => {
      const label = node.appendChild(document.createElement('span'));
      label.className = 'jp-git-diff-versions-label';
      label.textContent = shortLabel(text);
      label.title = text;
    };
    // The first commit of a file has no reference.
    if (referenceLabel) {
      addLabel(referenceLabel);
    }
    if (referenceLabel && challengerLabel) {
      const arrow = node.appendChild(document.createElement('span'));
      arrow.className = 'jp-git-diff-versions-arrow';
      arrow.textContent = '\u2192';
    }
    if (challengerLabel) {
      addLabel(challengerLabel);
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
