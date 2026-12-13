import { IDisposable } from '@lumino/disposable';
import { Signal } from '@lumino/signaling';
import 'jest';
import { createBrowserDiff } from '../components/diff/BrowserDiff';
import plugins from '../index';
import { getDiffProvider, GitExtension } from '../model';
import { Git } from '../tokens';

jest.mock('../components/diff/BrowserDiff', () => ({
  createBrowserDiff: jest.fn()
}));

const plugin = plugins.find(
  candidate => candidate.id === '@jupyterlab/git:browser-diff'
)!;

const registrations: IDisposable[] = [];

/**
 * Keep a registration, to remove it after the test.
 */
function keep<T extends (...args: any[]) => IDisposable>(register: T) {
  return jest.fn((...args: Parameters<T>) => {
    const registration = register(...args);
    registrations.push(registration);
    return registration;
  });
}

// The provider registry of the model, without the model.
const gitExtension = {
  registerDiffProvider: keep(GitExtension.prototype.registerDiffProvider),
  registerFallbackDiffProvider: keep(
    GitExtension.prototype.registerFallbackDiffProvider
  )
};

/**
 * Activate the plugin with a mocked application and mocked settings.
 */
async function activate(composite: { [key: string]: string } | null) {
  const settings = {
    composite: { ...composite },
    changed: new Signal<any, void>({}),
    set: jest.fn().mockResolvedValue(undefined)
  };
  await plugin.activate(
    { serviceManager: { contents: 'contents' } } as any,
    gitExtension,
    'renderMime',
    'editorServices',
    'editorExtensions',
    'languages',
    {
      load: composite
        ? jest.fn().mockResolvedValue(settings)
        : jest.fn().mockRejectedValue(new Error('No settings'))
    }
  );
  const setProvider = (provider: string): void => {
    settings.composite.diffProvider = provider;
    settings.changed.emit();
  };
  const browser = (): {
    notebook: Git.Diff.Factory;
    text: Git.Diff.Factory;
  } => ({
    notebook: gitExtension.registerDiffProvider.mock.calls
      .filter(call => call[0] === 'JupyterLabDiff')
      .pop()![2],
    text: gitExtension.registerFallbackDiffProvider.mock.calls
      .filter(call => call[0] !== plainText)
      .pop()![0]
  });
  return { browser, setProvider, settings };
}

const nbdime = jest.fn();
const plainText = jest.fn();

describe('browser diff plugin', () => {
  beforeEach(() => {
    // The providers of the plugins @jupyterlab/git:notebook-diff and
    // @jupyterlab/git:plain-text-diff
    gitExtension.registerDiffProvider('Nbdime', ['.ipynb'], nbdime);
    gitExtension.registerFallbackDiffProvider(plainText);
  });

  afterEach(() => {
    registrations.splice(0).forEach(registration => registration.dispose());
    gitExtension.registerDiffProvider.mockClear();
    gitExtension.registerFallbackDiffProvider.mockClear();
  });

  it('should register two providers without conflict support', async () => {
    await activate({ diffProvider: 'nbdime' });

    expect(gitExtension.registerDiffProvider).toHaveBeenLastCalledWith(
      'JupyterLabDiff',
      ['.ipynb'],
      expect.any(Function),
      { rank: -1, supportsConflicts: false }
    );
    expect(gitExtension.registerFallbackDiffProvider).toHaveBeenLastCalledWith(
      expect.any(Function),
      { rank: -1, supportsConflicts: false }
    );
  });

  it('should use the browser diffs if the setting selects them', async () => {
    const { browser } = await activate({ diffProvider: 'jupyterlab-diff' });

    expect(getDiffProvider('a.py', true)).toBe(browser().text);
    expect(getDiffProvider('b.ipynb', true)).toBe(browser().notebook);
  });

  it('should use the nbdime views by default', async () => {
    await activate({ diffProvider: 'nbdime' });

    expect(getDiffProvider('a.py', true)).toBe(plainText);
    expect(getDiffProvider('b.ipynb', true)).toBe(nbdime);
  });

  it('should use the nbdime views for the conflicts', async () => {
    await activate({ diffProvider: 'jupyterlab-diff' });

    expect(getDiffProvider('a.py', true, true)).toBe(plainText);
    expect(getDiffProvider('b.ipynb', true, true)).toBe(nbdime);
  });

  it('should be a fallback for the other providers', async () => {
    const { browser } = await activate({ diffProvider: 'nbdime' });

    registrations[0].dispose();
    registrations[1].dispose();

    expect(getDiffProvider('a.py', true)).toBe(browser().text);
    expect(getDiffProvider('b.ipynb', true)).toBe(browser().notebook);
  });

  it('should follow the changes of the setting', async () => {
    const { browser, setProvider } = await activate({ diffProvider: 'nbdime' });

    setProvider('jupyterlab-diff');
    setProvider('jupyterlab-diff');
    expect(gitExtension.registerDiffProvider).toHaveBeenCalledTimes(3);
    expect(getDiffProvider('a.py', true)).toBe(browser().text);
    expect(getDiffProvider('b.ipynb', true)).toBe(browser().notebook);

    setProvider('nbdime');
    expect(getDiffProvider('a.py', true)).toBe(plainText);
    expect(getDiffProvider('b.ipynb', true)).toBe(nbdime);

    // Only the last registrations of the plugin stay.
    registrations.slice(0, 2).forEach(registration => registration.dispose());
    expect(getDiffProvider('a.py', true)).toBe(browser().text);
    expect(getDiffProvider('b.ipynb', true)).toBe(browser().notebook);
    registrations.slice(-2).forEach(registration => registration.dispose());
    expect(getDiffProvider('a.py', true)).toBeUndefined();
    expect(getDiffProvider('b.ipynb', true)).toBeUndefined();
  });

  it('should ignore the key notebookDiffProvider', async () => {
    await activate({ notebookDiffProvider: 'jupyterlab-diff' });

    expect(getDiffProvider('a.py', true)).toBe(plainText);
    expect(getDiffProvider('b.ipynb', true)).toBe(nbdime);
  });

  it('should be a fallback if the settings do not load', async () => {
    const { browser } = await activate(null);

    expect(getDiffProvider('b.ipynb', true)).toBe(nbdime);
    registrations[0].dispose();
    expect(getDiffProvider('b.ipynb', true)).toBe(browser().notebook);
  });

  it('should pass the kind and the layout to the browser diff', async () => {
    const { browser, settings } = await activate({
      diffProvider: 'jupyterlab-diff',
      diffLayout: 'unified'
    });
    const options = { model: 'model' } as any;

    await browser().text(options);
    await browser().notebook(options);

    const create = createBrowserDiff as jest.Mock;
    expect(create.mock.calls.map(call => call[0].kind)).toEqual([
      'text',
      'notebook'
    ]);
    expect(create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        model: 'model',
        renderMime: 'renderMime',
        editorServices: 'editorServices',
        editorExtensions: 'editorExtensions',
        languages: 'languages',
        contents: 'contents',
        diffLayout: 'unified'
      })
    );

    // The layout menu of a tab saves the layout in the setting.
    create.mock.calls[0][0].onLayoutChange('split');
    expect(settings.set).toHaveBeenCalledWith('diffLayout', 'split');
  });
});
