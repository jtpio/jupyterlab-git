import { expect, IJupyterLabPageFixture, test } from '@jupyterlab/galata';
import { Locator } from '@playwright/test';

// JupyterLite has no server: the site keeps the files in the browser.
test.use({ autoGoto: false, tmpPath: '' });

/**
 * Prompt of the terminal: `js-shell:` before @jupyterlite/terminal 1.9, then the
 * working directory.
 */
const PROMPT = /^(js-shell:|\/drive\S*\$)/;

/**
 * Run a command line in the terminal, and open the terminal if needed.
 */
async function runInTerminal(
  page: IJupyterLabPageFixture,
  command: string
): Promise<Locator> {
  if (!(await page.getByRole('tab', { name: 'Terminal 1' }).count())) {
    await page.menu.clickMenuItem('File>New>Terminal');
  }
  await page.activity.activateTab('Terminal 1');
  const terminal = page.locator('.jp-Terminal').getByRole('list');
  const prompts = terminal.getByRole('listitem').filter({ hasText: PROMPT });
  await expect(prompts.last()).toHaveText(new RegExp(`${PROMPT.source}\\s*$`));
  const count = await prompts.count();

  const input = page.getByRole('textbox', { name: 'Terminal input' });
  await input.pressSequentially(command);
  await input.press('Enter');
  // The shell shows a new prompt when the command ends.
  await expect(prompts).toHaveCount(count + 1);
  return terminal;
}

/**
 * Create a repository in the terminal and open its folder in the file browser.
 */
async function createRepository(
  page: IJupyterLabPageFixture,
  command: string
): Promise<void> {
  await runInTerminal(
    page,
    `mkdir project; cd project; git init; git config set user.name "Jane Doe"; git config set user.email jane@example.com; ${command}`
  );
  await page.sidebar.openTab('filebrowser');
  await page.getByRole('listitem', { name: /^Name: project/ }).dblclick();
  await page.sidebar.openTab('jp-git-sessions');
}

/**
 * Get a file of the Git panel by its name and status.
 */
function gitFile(
  page: IJupyterLabPageFixture,
  name: string,
  status: string
): Locator {
  return page.locator('#jp-git-sessions').getByTitle(`${name} • ${status}`);
}

/**
 * Get the header of a section of the Git panel.
 */
function section(page: IJupyterLabPageFixture, name: string): Locator {
  return page
    .locator('#jp-git-sessions .jp-AccordionPanel-title')
    .filter({ has: page.getByText(name, { exact: true }) });
}

test.describe('Git in JupyterLite', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto();
  });

  test('should commit a file of the terminal with the Git panel', async ({
    page
  }) => {
    await page.sidebar.openTab('jp-git-sessions');
    await page.getByRole('button', { name: 'Initialize a Repository' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Yes' }).click();
    await expect(page.getByTitle('Current branch: master')).toBeVisible();

    await runInTerminal(page, 'echo hello > hello.txt');

    await page.sidebar.openTab('jp-git-sessions');
    await gitFile(page, 'hello.txt', 'Untracked').hover();
    await page.getByRole('button', { name: 'Track this file' }).click();
    await expect(gitFile(page, 'hello.txt', 'Added')).toBeVisible();

    await page
      .getByRole('textbox', { name: 'Commit message (Ctrl+Enter to commit)' })
      .fill('Add hello');
    await page.getByRole('button', { name: 'Commit', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByPlaceholder('Name').fill('Jane Doe');
    await dialog.getByPlaceholder('Email').fill('jane@example.com');
    await dialog.getByRole('button', { name: 'OK' }).click();

    await expect(page.getByText('Committed changes.')).toBeVisible();
    await expect(
      page.locator('#jp-git-sessions').getByText('Add hello')
    ).toBeVisible();

    const terminal = await runInTerminal(page, 'git log');
    await expect(terminal).toContainText('Add hello');
    await expect(terminal).toContainText('Author: Jane Doe');
  });

  test('should show the commits and the branches of the terminal', async ({
    page
  }) => {
    await createRepository(
      page,
      'echo one > one.txt; git add one.txt; git commit -m "First commit"'
    );
    await expect(page.getByTitle('Current branch: master')).toBeVisible();
    await expect(
      page.locator('#jp-git-sessions').getByText('First commit')
    ).toBeVisible();

    await page.getByRole('button', { name: 'New Branch' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('textbox', { name: 'Name' }).fill('feature/one');
    await dialog.getByRole('button', { name: 'Create Branch' }).click();
    await expect(page.getByTitle('Current branch: feature/one')).toBeVisible();

    const terminal = await runInTerminal(page, 'git branch');
    await expect(terminal).toContainText('feature/one');
  });

  test('should show the diff of a file', async ({ page }) => {
    await createRepository(
      page,
      'echo one > one.txt; git add one.txt; git commit -m "First commit"; echo two >> one.txt'
    );
    await gitFile(page, 'one.txt', 'Modified').hover();
    await page.getByRole('button', { name: 'Diff this file' }).click();

    const diff = page.getByRole('tabpanel', { name: 'one.txt' });
    await expect(diff.getByText('INDEX')).toBeVisible();
    await expect(diff.getByRole('textbox').first()).toHaveText('one');
    await expect(diff.getByRole('textbox').last()).toHaveText('onetwo');
  });

  test('should unstage a file and keep the other staged changes', async ({
    page
  }) => {
    await createRepository(
      page,
      'echo one > one.txt; echo two > two.txt; git add one.txt two.txt; git commit -m "First commit"; echo 1 >> one.txt; echo 2 >> two.txt; git add one.txt two.txt; echo 3 >> two.txt'
    );
    await expect(section(page, 'Staged')).toContainText('2');

    await gitFile(page, 'one.txt', 'Modified').first().hover();
    await page.getByRole('button', { name: 'Unstage this change' }).click();

    await expect(section(page, 'Staged')).toContainText('1');
    await expect(section(page, 'Changed')).toContainText('2');
    const terminal = await runInTerminal(page, 'git status --short');
    await expect(terminal).toContainText(' M one.txt');
    await expect(terminal).toContainText('MM two.txt');
  });

  test('should discard the unstaged changes and keep the staged changes', async ({
    page
  }) => {
    await createRepository(
      page,
      'echo one > one.txt; echo two > two.txt; git add one.txt two.txt; git commit -m "First commit"; echo 1 >> one.txt; git add one.txt; echo 2 >> one.txt; echo 3 >> two.txt'
    );
    const changed = section(page, 'Changed');
    await expect(changed).toContainText('2');

    await changed.hover();
    await changed.getByRole('button', { name: 'Discard All Changes' }).click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Discard' })
      .click();

    await expect(gitFile(page, 'two.txt', 'Modified')).toHaveCount(0);
    await expect(gitFile(page, 'one.txt', 'Modified')).toHaveCount(1);
    const terminal = await runInTerminal(page, 'git status --short');
    await expect(terminal).toContainText('M  one.txt');
  });
});
