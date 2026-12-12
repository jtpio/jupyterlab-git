import { expect, galata, test } from '@jupyterlab/galata';
import path from 'path';
import { extractFile } from './utils';

const baseRepositoryPath = 'test-repository.tar.gz';
test.use({
  autoGoto: false,
  mockSettings: {
    ...galata.DEFAULT_SETTINGS,
    '@jupyterlab/git:plugin': {
      notebookDiffProvider: 'jupyterlab-diff'
    }
  }
});

test.describe('Browser notebook diff', () => {
  test.beforeEach(async ({ page, request, tmpPath }) => {
    await extractFile(
      request,
      path.resolve(__dirname, 'data', baseRepositoryPath),
      path.join(tmpPath, 'repository.tar.gz')
    );

    await page.goto(`tree/${tmpPath}/test-repository`);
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

    const diff = page.locator('.jp-git-BrowserNotebookDiff');
    const versions = page.locator('.jp-git-diff-versions');
    await expect(versions).toHaveText(/^79fe962\s*→\s*51fe1f8$/);
    await expect(versions.locator('span').first()).toHaveAttribute(
      'title',
      '79fe96219f6eaec1ae607c7c8d21d5b269a6dd29'
    );
    await expect(
      diff.locator('.jp-NotebookDiff-cell.jp-mod-modified').first()
    ).toBeVisible();
    await expect(page.locator('.nbdime-Widget')).toHaveCount(0);
    // The notebook has the focus, so that the keyboard scrolls it.
    await expect(diff.locator('.jp-NotebookDiff :focus')).toHaveCount(1);

    await page.locator('.jp-git-diff-hide-unchanged').click();
    await expect(
      diff.locator('.jp-NotebookDiff-cell.jp-mod-unchanged').first()
    ).toBeVisible();
    await expect(diff.locator('.jp-NotebookDiff :focus')).toHaveCount(1);
  });

  test('should keep the focus in the diff after a refresh', async ({
    page,
    tmpPath
  }) => {
    // Save with the page: the diff tab listens to its contents manager.
    const edit = (source: string) =>
      page.evaluate(
        async ({ path, source }) => {
          const contents = window.jupyterapp.serviceManager.contents;
          const model = await contents.get(path, { content: true });
          model.content.cells[0].source = source;
          await contents.save(path, model);
        },
        { path: `${tmpPath}/test-repository/example.ipynb`, source }
      );
    await page.sidebar.openTab('jp-git-sessions');
    await edit('first change');
    await page
      .getByRole('button', {
        name: 'Refresh the repository to detect local and remote changes'
      })
      .click();
    const file = page.getByTitle('example.ipynb • Modified', { exact: true });
    await file.hover();
    await file.locator('button[title="Diff this file"]').click();
    const diff = page.locator('.jp-git-BrowserNotebookDiff');
    await expect(diff.locator('.jp-NotebookDiff-cell').first()).toContainText(
      'first change'
    );

    await edit('second change');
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

    await page.getByTitle('example.ipynb • Conflicted').click({
      clickCount: 2
    });

    await expect(page.locator('.jp-Notebook-merge')).toBeVisible();
    await expect(page.locator('.jp-git-BrowserNotebookDiff')).toHaveCount(0);
  });
});
