import {
  CodeMirrorEditorFactory,
  CodeMirrorMimeTypeService,
  EditorLanguageRegistry
} from '@jupyterlab/codemirror';
import { RenderMimeRegistry } from '@jupyterlab/rendermime';
import { Contents } from '@jupyterlab/services';
import { Toolbar } from '@jupyterlab/ui-components';
import { Widget } from '@lumino/widgets';
import 'jest';
import { NotebookDiffWidget } from 'jupyterlab-diff/lib/notebook';
import {
  BrowserNotebookDiff,
  createBrowserNotebookDiff
} from '../../components/diff/BrowserNotebookDiff';
import { DiffModel } from '../../components/diff/model';
import { Git } from '../../tokens';

const languages = new EditorLanguageRegistry();
const editorServices = {
  factoryService: new CodeMirrorEditorFactory({ languages }),
  mimeTypeService: new CodeMirrorMimeTypeService(languages)
};

function notebook(sources: { [id: string]: string }): string {
  return JSON.stringify({
    cells: Object.entries(sources).map(([id, source]) => ({
      cell_type: 'code',
      id,
      source,
      metadata: {},
      outputs: [],
      execution_count: null
    })),
    metadata: {},
    nbformat: 4,
    nbformat_minor: 5
  });
}

const widgets: Widget[] = [];

/**
 * Create a diff model. The challenger content can change or be a promise.
 */
function createModel(
  reference: string,
  challenger: string | (() => Promise<string>),
  challengerLabel = 'WORKING',
  referenceLabel = '83baee'
): DiffModel {
  return new DiffModel({
    challenger: {
      content:
        typeof challenger === 'string'
          ? () => Promise.resolve(challenger)
          : challenger,
      label: challengerLabel,
      source: Git.Diff.SpecialRef.WORKING
    },
    reference: {
      content: () => Promise.resolve(reference),
      label: referenceLabel,
      source: '83baee'
    },
    filename: 'to/File.ipynb',
    repositoryPath: 'path'
  });
}

function createWidget(
  reference: string,
  challenger: string | (() => Promise<string>),
  challengerLabel?: string
): BrowserNotebookDiff {
  const widget = new BrowserNotebookDiff({
    model: createModel(reference, challenger, challengerLabel),
    renderMime: new RenderMimeRegistry(),
    editorServices
  });
  widgets.push(widget);
  return widget;
}

/**
 * Get the diff status of each cell on display.
 */
function cellStatuses(widget: BrowserNotebookDiff): (string | undefined)[] {
  const diffWidget = widget.widgets.find(
    child => child instanceof NotebookDiffWidget
  ) as NotebookDiffWidget;
  return diffWidget.notebook.widgets.map(cell =>
    ['unchanged', 'modified', 'removed', 'added'].find(status =>
      cell.hasClass(`jp-mod-${status}`)
    )
  );
}

describe('BrowserNotebookDiff', () => {
  afterEach(() => {
    widgets.splice(0).forEach(widget => widget.dispose());
    jest.restoreAllMocks();
  });

  it('should show the status of each cell', async () => {
    // Given
    const widget = createWidget(
      notebook({ a: 'a = 1', b: 'b = 2', c: 'c = 3' }),
      notebook({ a: 'a = 1', b: 'b = 20', d: 'd = 4' })
    );
    widget.areUnchangedCellsHidden = false;

    // When
    await widget.refresh();

    // Then
    expect(widget.node.querySelectorAll('.jp-git-diff-error')).toHaveLength(0);
    expect(cellStatuses(widget)).toEqual([
      'unchanged',
      'modified',
      'removed',
      'added'
    ]);
  });

  it('should hide the unchanged cells by default', async () => {
    // Given
    const widget = createWidget(
      notebook({ a: 'a = 1' }),
      notebook({ a: 'a = 1', b: 'b = 2' })
    );

    // When
    await widget.refresh();

    // Then
    const diff = widget.node.querySelector('.jp-NotebookDiff')!;
    expect(widget.areUnchangedCellsHidden).toBe(true);
    expect(diff.classList.contains('jp-mod-hideUnchanged')).toBe(true);
    // One row replaces the unchanged cells.
    expect(cellStatuses(widget)).toEqual([undefined, 'added']);

    widget.areUnchangedCellsHidden = false;
    expect(diff.classList.contains('jp-mod-hideUnchanged')).toBe(false);
    expect(cellStatuses(widget)).toEqual(['unchanged', 'added']);
  });

  it('should show all the cells of a new notebook as added', async () => {
    // Given
    const widget = createWidget('', notebook({ a: 'a = 1', b: 'b = 2' }));

    // When
    await widget.refresh();

    // Then
    expect(cellStatuses(widget)).toEqual(['added', 'added']);
  });

  it('should show all the cells of a deleted notebook as removed', async () => {
    // Given
    const widget = createWidget(notebook({ a: 'a = 1', b: 'b = 2' }), '');

    // When
    await widget.refresh();

    // Then
    expect(cellStatuses(widget)).toEqual(['removed', 'removed']);
  });

  it('should show a message for notebooks without cells', async () => {
    // Given
    const widget = createWidget(notebook({}), notebook({}));

    // When
    await widget.refresh();

    // Then
    expect(widget.node.querySelectorAll('.jp-git-diff-error')).toHaveLength(0);
    expect(cellStatuses(widget)).toEqual([]);
    expect(
      widget.node.querySelector('.jp-NotebookDiff-info')!.textContent
    ).toBeTruthy();
  });

  it('should show a collapsed cell with its content', async () => {
    // Given
    const collapsed = JSON.parse(notebook({ a: 'a = 2' }));
    collapsed.cells[0].metadata = {
      collapsed: true,
      jupyter: { source_hidden: true, outputs_hidden: true }
    };
    const widget = createWidget(
      notebook({ a: 'a = 1' }),
      JSON.stringify(collapsed)
    );

    // When
    await widget.refresh();

    // Then
    const diffWidget = widget.widgets.find(
      child => child instanceof NotebookDiffWidget
    ) as NotebookDiffWidget;
    const cell = diffWidget.notebook.widgets[0];
    expect(cell.inputHidden).toBe(false);
    expect(cell.model.getMetadata('collapsed')).toBeUndefined();
    expect(cell.model.getMetadata('jupyter')).toEqual({});
  });

  it('should render an error if a file is not a notebook', async () => {
    // Given
    const widget = createWidget(
      notebook({ a: 'a = 1' }),
      '<img src=x onerror="window.__jupyterLabGitXss = true">'
    );
    jest.spyOn(console, 'error').mockImplementation(() => undefined);

    // When
    await widget.refresh();

    // Then
    const error = widget.node.querySelector('.jp-git-diff-error')!;
    expect(error.querySelector('img')).toBeNull();
    expect(
      error.querySelector('.jp-git-diff-error-message')!.textContent
    ).toBeTruthy();
    expect(widget.node.querySelectorAll('.jp-NotebookDiff')).toHaveLength(0);
  });

  it('should show the new content on refresh', async () => {
    // Given
    let challenger = notebook({ a: 'a = 1', b: 'b = 2' });
    const widget = createWidget(notebook({ a: 'a = 1' }), () =>
      Promise.resolve(challenger)
    );
    await widget.refresh();
    expect(cellStatuses(widget)).toEqual([undefined, 'added']);

    const setNotebooks = jest.spyOn(
      NotebookDiffWidget.prototype,
      'setNotebooks'
    );

    // When
    challenger = notebook({ a: 'a = 10' });
    await widget.refresh();

    // Then
    expect(cellStatuses(widget)).toEqual(['modified']);
    expect(widget.node.querySelectorAll('.jp-NotebookDiff')).toHaveLength(1);
    // The scroll position stays the same.
    expect(setNotebooks).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      true
    );
  });

  it('should show the diff again after an error', async () => {
    // Given
    let challenger = 'not a notebook';
    const widget = createWidget(notebook({ a: 'a = 1' }), () =>
      Promise.resolve(challenger)
    );
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await widget.refresh();
    expect(widget.node.querySelectorAll('.jp-git-diff-error')).toHaveLength(1);

    // When
    challenger = notebook({ a: 'a = 2' });
    await widget.refresh();

    // Then
    expect(widget.node.querySelectorAll('.jp-git-diff-error')).toHaveLength(0);
    expect(cellStatuses(widget)).toEqual(['modified']);
  });

  it('should do nothing if it is disposed during the refresh', async () => {
    // Given
    let resolve: (content: string) => void = () => undefined;
    const widget = createWidget(
      notebook({ a: 'a = 1' }),
      () => new Promise<string>(resolver => (resolve = resolver))
    );
    const error = jest.spyOn(console, 'error');
    const refreshed = widget.refresh();

    // When
    widget.dispose();
    resolve(notebook({ a: 'a = 2' }));

    // Then
    await expect(refreshed).resolves.toBeUndefined();
    expect(error).not.toHaveBeenCalled();
  });

  it('should not update the diff if it is disposed during a later refresh', async () => {
    // Given
    let content = () => Promise.resolve(notebook({ a: 'a = 2' }));
    const widget = createWidget(notebook({ a: 'a = 1' }), () => content());
    await widget.refresh();
    let resolve: (content: string) => void = () => undefined;
    content = () => new Promise<string>(resolver => (resolve = resolver));
    const setNotebooks = jest.spyOn(
      NotebookDiffWidget.prototype,
      'setNotebooks'
    );
    const refreshed = widget.refresh();

    // When
    widget.dispose();
    resolve(notebook({ a: 'a = 3' }));

    // Then
    await expect(refreshed).resolves.toBeUndefined();
    expect(setNotebooks).not.toHaveBeenCalled();
  });

  it('should not report an error if it is disposed during a failed refresh', async () => {
    // Given
    let reject: (reason: Error) => void = () => undefined;
    const widget = createWidget(
      notebook({ a: 'a = 1' }),
      () => new Promise<string>((resolver, rejecter) => (reject = rejecter))
    );
    const error = jest.spyOn(console, 'error');
    const refreshed = widget.refresh();

    // When
    widget.dispose();
    reject(new Error('Not found'));

    // Then
    await expect(refreshed).resolves.toBeUndefined();
    expect(error).not.toHaveBeenCalled();
  });

  it('should resolve the relative links from the notebook file', async () => {
    // Given
    const contents = {
      getDownloadUrl: jest.fn((path: string) => Promise.resolve(path))
    } as any as Contents.IManager;
    const renderMime = new RenderMimeRegistry();
    const clone = jest.spyOn(renderMime, 'clone');

    // When
    widgets.push(
      new BrowserNotebookDiff({
        model: createModel(notebook({}), notebook({})),
        renderMime,
        editorServices,
        contents
      })
    );

    // Then
    const resolver = clone.mock.calls[0][0]!.resolver!;
    expect(await resolver.resolveUrl('pic.png')).toMatch(
      /(^|\/)path\/to\/pic\.png$/
    );
  });

  it('should not resolve merge conflicts', async () => {
    const widget = createWidget(notebook({}), notebook({}));
    expect(widget.isFileResolved).toBe(false);
    await expect(widget.getResolvedFile()).rejects.toThrow();
  });
});

describe('createBrowserNotebookDiff', () => {
  afterEach(() => {
    widgets.splice(0).forEach(widget => widget.dispose());
  });

  async function create(
    toolbar: Toolbar,
    challengerLabel?: string,
    referenceLabel?: string
  ): Promise<BrowserNotebookDiff> {
    const widget = await createBrowserNotebookDiff({
      model: createModel(
        notebook({ a: 'a = 1' }),
        notebook({ a: 'a = 1', b: 'b = 2' }),
        challengerLabel,
        referenceLabel
      ),
      renderMime: new RenderMimeRegistry(),
      editorServices,
      toolbar
    });
    widgets.push(widget, toolbar);
    return widget;
  }

  it('should add the labels of the two versions as text', async () => {
    // Given
    const maliciousLabel =
      '<img src=x onerror="window.__jupyterLabGitXss = true">.ipynb';
    const toolbar = new Toolbar();

    // When
    const widget = await create(toolbar, maliciousLabel);

    // Then
    const versions = toolbar.node.querySelector('.jp-git-diff-versions')!;
    expect(versions.querySelector('img')).toBeNull();
    expect(Array.from(versions.children).map(node => node.textContent)).toEqual(
      ['83baee', '\u2192', maliciousLabel]
    );
    expect(versions.lastElementChild!.getAttribute('title')).toEqual(
      maliciousLabel
    );
    // One view has the two versions: no banner above two columns.
    expect(widget.node.querySelector('.jp-git-diff-banner')).toBeNull();
  });

  it('should show a short text for a long label', async () => {
    // Given
    const hash = '0123456789abcdef0123456789abcdef01234567';
    const renamed = 'notebooks/analysis/sales_2025.ipynb (79fe962)';
    const toolbar = new Toolbar();

    // When
    await create(toolbar, renamed, hash);

    // Then
    const labels = Array.from(
      toolbar.node.querySelectorAll('.jp-git-diff-versions-label')
    );
    expect(labels.map(label => label.textContent)).toEqual([
      '0123456',
      'sales_2025.ipynb (79fe962)'
    ]);
    expect(labels.map(label => label.getAttribute('title'))).toEqual([
      hash,
      renamed
    ]);
  });

  it('should add no label and no arrow for a missing reference', async () => {
    // Given
    const toolbar = new Toolbar();

    // When
    await create(toolbar, 'WORKING', '');

    // Then
    const versions = toolbar.node.querySelector('.jp-git-diff-versions')!;
    expect(Array.from(versions.children).map(node => node.textContent)).toEqual(
      ['WORKING']
    );
  });

  it('should add a checkbox that hides the unchanged cells', async () => {
    // Given
    const toolbar = new Toolbar();
    Widget.attach(toolbar, document.body);
    const widget = await create(toolbar);
    const checkbox = toolbar.node.querySelector<HTMLInputElement>(
      'input.jp-git-diff-hide-unchanged'
    )!;
    expect(checkbox.checked).toBe(true);
    expect(cellStatuses(widget)).toEqual([undefined, 'added']);
    const activate = jest.spyOn(widget, 'activate');

    // When
    checkbox.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    // Then
    expect(widget.areUnchangedCellsHidden).toBe(false);
    expect(cellStatuses(widget)).toEqual(['unchanged', 'added']);
    // The focus stays on the checkbox after a click from the keyboard.
    expect(activate).not.toHaveBeenCalled();

    // When
    checkbox.dispatchEvent(
      new MouseEvent('click', { bubbles: true, detail: 1 })
    );

    // Then
    expect(widget.areUnchangedCellsHidden).toBe(true);
    expect(activate).toHaveBeenCalledTimes(1);
  });

  it('should accept a toolbar that is disposed during the load', async () => {
    const toolbar = new Toolbar();
    toolbar.dispose();

    const widget = await create(toolbar);

    expect(cellStatuses(widget)).toEqual([undefined, 'added']);
  });
});
