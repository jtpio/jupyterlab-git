import {
  CodeMirrorEditorFactory,
  CodeMirrorMimeTypeService,
  EditorLanguageRegistry
} from '@jupyterlab/codemirror';
import { RenderMimeRegistry } from '@jupyterlab/rendermime';
import 'jest';
import { NotebookDiffWidget } from 'jupyterlab-diff/lib/notebook';
import { BrowserNotebookDiff } from '../../components/diff/BrowserNotebookDiff';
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

function createWidget(
  reference: string,
  challenger: string,
  challengerLabel = 'WORKING'
): BrowserNotebookDiff {
  const model = new DiffModel({
    challenger: {
      content: () => Promise.resolve(challenger),
      label: challengerLabel,
      source: Git.Diff.SpecialRef.WORKING
    },
    reference: {
      content: () => Promise.resolve(reference),
      label: '83baee',
      source: '83baee'
    },
    filename: 'to/File.ipynb',
    repositoryPath: 'path'
  });
  return new BrowserNotebookDiff({
    model,
    renderMime: new RenderMimeRegistry(),
    editorServices
  });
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

  it('should render diff header labels as text', async () => {
    // Given
    const maliciousLabel =
      '<img src=x onerror="window.__jupyterLabGitXss = true">.ipynb';
    const widget = createWidget(
      notebook({ a: 'a = 1' }),
      notebook({ a: 'a = 2' }),
      maliciousLabel
    );

    // When
    await widget.refresh();

    // Then
    const header = widget.node.querySelector('.jp-git-diff-banner')!;
    expect(header.querySelector('img')).toBeNull();
    expect(header.textContent).toContain(maliciousLabel);
  });

  it('should render an error if a file is not a notebook', async () => {
    // Given
    const widget = createWidget(
      notebook({ a: 'a = 1' }),
      '<img src=x onerror="window.__jupyterLabGitXss = true">'
    );
    jest.spyOn(console, 'error').mockImplementation(() => {
      /* The widget logs the error. */
    });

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

  it('should not resolve merge conflicts', async () => {
    const widget = createWidget(notebook({}), notebook({}));
    expect(widget.isFileResolved).toBe(false);
    await expect(widget.getResolvedFile()).rejects.toThrow();
  });
});
