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
    await expect(diff.locator('.jp-git-diff-banner')).toHaveText(
      /79fe96219f6eaec1ae607c7c8d21d5b269a6dd29\s*→\s*51fe1f8995113884e943201341a5d5b7a1393e24/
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
