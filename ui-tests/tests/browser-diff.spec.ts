import {
  expect,
  galata,
  IJupyterLabPageFixture,
  test
} from '@jupyterlab/galata';
import path from 'path';
import { extractFile } from './utils';

const baseRepositoryPath = 'test-repository.tar.gz';
test.use({
  autoGoto: false,
  mockSettings: {
    ...galata.DEFAULT_SETTINGS,
    '@jupyterlab/git:plugin': {
      diffProvider: 'jupyterlab-diff'
    }
  }
});

test.beforeEach(async ({ page, request, tmpPath }) => {
  await extractFile(
    request,
    path.resolve(__dirname, 'data', baseRepositoryPath),
    path.join(tmpPath, 'repository.tar.gz')
  );

  await page.goto(`tree/${tmpPath}/test-repository`);
});

/**
 * Replace a text in a file. Save with the page: the diff tab listens to its
 * contents manager.
 */
async function editText(
  page: IJupyterLabPageFixture,
  path: string,
  text: string,
  newText: string
): Promise<void> {
  await page.evaluate(
    async ({ path, text, newText }) => {
      const contents = window.jupyterapp.serviceManager.contents;
      const model = await contents.get(path, {
        content: true,
        format: 'text',
        type: 'file'
      });
      await contents.save(path, {
        content: model.content.replace(text, newText),
        format: 'text',
        type: 'file'
      });
    },
    { path, text, newText }
  );
}

/**
 * Change the source of the first cell of a notebook.
 */
async function editNotebook(
  page: IJupyterLabPageFixture,
  path: string,
  source: string
): Promise<void> {
  await page.evaluate(
    async ({ path, source }) => {
      const contents = window.jupyterapp.serviceManager.contents;
      const model = await contents.get(path, { content: true });
      model.content.cells[0].source = source;
      await contents.save(path, model);
    },
    { path, source }
  );
}

/**
 * Open the diff of a changed file from the Git panel.
 */
async function openDiff(
  page: IJupyterLabPageFixture,
  name: string
): Promise<void> {
  await page.sidebar.openTab('jp-git-sessions');
  await page
    .getByRole('button', {
      name: 'Refresh the repository to detect local and remote changes'
    })
    .click();
  const file = page.getByTitle(`${name} • Modified`, { exact: true });
  await file.hover();
  await file.locator('button[title="Diff this file"]').click();
}

/**
 * Merge the branch with conflicts into the current branch.
 */
async function mergeWithConflicts(page: IJupyterLabPageFixture): Promise<void> {
  await page.sidebar.openTab('jp-git-sessions');

  // Collapse Changes and History to expose the branch list.
  await page.getByRole('heading', { name: 'Changes' }).click();
  await page.getByRole('heading', { name: 'History' }).click();

  await page.locator('text=a-branch').hover();
  await page
    .getByRole('button', {
      name: 'Merge this branch into the current one',
      exact: true
    })
    .click();

  await page.getByRole('heading', { name: 'Changes' }).click();
  await page
    .getByRole('button', {
      name: 'Refresh the repository to detect local and remote changes'
    })
    .click();
}

test.describe('Browser diff', () => {
  test('should display a text file diff in two editors', async ({
    page,
    tmpPath
  }) => {
    await editText(
      page,
      `${tmpPath}/test-repository/another_file.txt`,
      'Lorem ipsum',
      'Lorem gypsum'
    );
    await openDiff(page, 'another_file.txt');

    const diff = page.locator('.jp-git-BrowserDiff');
    await expect(diff.locator('.jp-FileDiff .cm-mergeView')).toBeVisible();
    await expect(diff.locator('.cm-merge-a')).toContainText('Lorem ipsum');
    await expect(diff.locator('.cm-merge-b')).toContainText('Lorem gypsum');
    await expect(page.locator('.jp-git-diff-banner')).toHaveCount(0);
    await expect(page.locator('.jp-git-diff-versions')).toHaveText(
      /^INDEX\s*→\s*WORKING$/
    );
    await expect(page.locator('.jp-DiffToolbar-layout select')).toHaveValue(
      'split'
    );
    await expect(page.locator('.jp-DiffToolbar-hideUnchanged')).toHaveText(
      'Hide unchanged lines'
    );
  });

  test('should change the layout and use it for the next diff', async ({
    page,
    tmpPath
  }) => {
    await editText(
      page,
      `${tmpPath}/test-repository/another_file.txt`,
      'Lorem ipsum',
      'Lorem gypsum'
    );
    await editText(
      page,
      `${tmpPath}/test-repository/file.txt`,
      'Master title',
      'Main title'
    );
    await openDiff(page, 'another_file.txt');
    const first = page.locator('.jp-git-diff-parent-widget').first();
    await expect(first.locator('.cm-mergeView')).toBeVisible();

    await first
      .locator('.jp-DiffToolbar-layout select')
      .selectOption('unified');

    await expect(first.locator('.cm-mergeView')).toHaveCount(0);
    await expect(first.locator('.cm-deletedChunk')).toContainText(
      'Lorem ipsum'
    );

    await openDiff(page, 'file.txt');
    const second = page.locator('.jp-git-diff-parent-widget').last();
    await expect(second.locator('.cm-deletedChunk')).toContainText(
      'Master title'
    );
    await expect(second.locator('.jp-DiffToolbar-layout select')).toHaveValue(
      'unified'
    );
  });

  test('should display the notebook diff from the file history', async ({
    page
  }) => {
    await page.sidebar.openTab('filebrowser');
    await page.getByText('example.ipynb').click({
      button: 'right'
    });
    await page.getByRole('menu').getByText('Git').hover();
    await page.click('#jp-contextmenu-git >> text=History');

    await page.waitForSelector('#jp-git-sessions >> ol >> text=example.ipynb');

    const commits = page.locator('li[title="View file changes"]');

    await expect.poll(() => commits.count()).toBeGreaterThanOrEqual(2);

    await commits.last().locator('button[title="Select for compare"]').click();
    await commits
      .first()
      .locator('button[title="Compare with selected"]')
      .click();

    const diff = page.locator('.jp-git-BrowserDiff');
    const versions = page.locator('.jp-git-diff-versions');
    await expect(versions).toHaveText(/^79fe962\s*→\s*51fe1f8$/);
    await expect(versions.locator('span').first()).toHaveAttribute(
      'title',
      '79fe96219f6eaec1ae607c7c8d21d5b269a6dd29'
    );
    await expect(
      diff
        .locator(
          '.jp-NotebookDiff-cell.jp-mod-modified .jp-SourceDiff.jp-mod-split'
        )
        .first()
    ).toBeVisible();
    await expect(page.locator('.nbdime-Widget')).toHaveCount(0);
    // The notebook has the focus, so that the keyboard scrolls it.
    await expect(diff.locator('.jp-NotebookDiff :focus')).toHaveCount(1);

    await page.locator('.jp-DiffToolbar-hideUnchanged input').click();
    await expect(
      diff.locator('.jp-NotebookDiff-cell.jp-mod-unchanged').first()
    ).toBeVisible();
    await expect(diff.locator('.jp-NotebookDiff :focus')).toHaveCount(1);
  });

  test('should keep the focus in the diff after a refresh', async ({
    page,
    tmpPath
  }) => {
    const notebook = `${tmpPath}/test-repository/example.ipynb`;
    await editNotebook(page, notebook, 'first change');
    await openDiff(page, 'example.ipynb');
    const diff = page.locator('.jp-git-BrowserDiff');
    await expect(diff.locator('.jp-NotebookDiff-cell').first()).toContainText(
      'first change'
    );

    await editNotebook(page, notebook, 'second change');
    await page.locator('.jp-git-diff-refresh').click();

    await expect(diff.locator('.jp-NotebookDiff-cell').first()).toContainText(
      'second change'
    );
    await expect(page.locator('.jp-git-diff-refresh')).toBeHidden();
    await expect(diff.locator('.jp-NotebookDiff :focus')).toHaveCount(1);
  });

  test('should use nbdime for a notebook with a merge conflict', async ({
    page
  }) => {
    await mergeWithConflicts(page);

    await page.getByTitle('example.ipynb • Conflicted').click({
      clickCount: 2
    });

    await expect(page.locator('.jp-Notebook-merge')).toBeVisible();
    await expect(page.locator('.jp-git-BrowserDiff')).toHaveCount(0);
  });

  test('should use nbdime for a text file with a merge conflict', async ({
    page
  }) => {
    await mergeWithConflicts(page);

    await page
      .getByTitle('file.txt • Conflicted', { exact: true })
      .click({ clickCount: 2 });

    await expect(page.locator('.jp-git-PlainText-diff')).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Mark as resolved' })
    ).toBeVisible();
    await expect(page.locator('.jp-git-BrowserDiff')).toHaveCount(0);
  });
});

test.describe('Browser diff with the nbdime setting', () => {
  test.use({
    mockSettings: {
      ...galata.DEFAULT_SETTINGS,
      '@jupyterlab/git:plugin': {
        diffProvider: 'nbdime'
      }
    }
  });

  test('should use nbdime for a text file', async ({ page, tmpPath }) => {
    await editText(
      page,
      `${tmpPath}/test-repository/file.txt`,
      'Master title',
      'Main title'
    );

    await openDiff(page, 'file.txt');

    await expect(page.locator('.jp-git-PlainText-diff')).toBeVisible();
    await expect(page.locator('.jp-git-BrowserDiff')).toHaveCount(0);
  });
});
