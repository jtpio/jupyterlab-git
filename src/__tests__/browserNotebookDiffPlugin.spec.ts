import { IDisposable } from '@lumino/disposable';
import { Signal } from '@lumino/signaling';
import 'jest';
import plugins from '../index';
import { getDiffProvider, GitExtension } from '../model';
import { Git } from '../tokens';

const plugin = plugins.find(
  candidate => candidate.id === '@jupyterlab/git:browser-notebook-diff'
)!;

const registrations: IDisposable[] = [];

// The provider registry of the model, without the model.
const gitExtension = {
  registerDiffProvider: jest.fn(
    (...args: Parameters<GitExtension['registerDiffProvider']>) => {
      const registration = GitExtension.prototype.registerDiffProvider(...args);
      registrations.push(registration);
      return registration;
    }
  ),
  registerFallbackDiffProvider:
    GitExtension.prototype.registerFallbackDiffProvider
};

/**
 * Activate the plugin with a mocked application and mocked settings.
 */
async function activate(provider: string | null) {
  const settings = {
    composite: { notebookDiffProvider: provider },
    changed: new Signal<any, void>({})
  };
  await plugin.activate(
    null as any,
    gitExtension,
    null, // renderMime
    null, // editorServices
    {
      load: provider
        ? jest.fn().mockResolvedValue(settings)
        : jest.fn().mockRejectedValue(new Error('No settings'))
    }
  );
  const setProvider = (provider: string): void => {
    settings.composite.notebookDiffProvider = provider;
    settings.changed.emit();
  };
  const browser = (): Git.Diff.Factory =>
    gitExtension.registerDiffProvider.mock.calls
      .filter(call => call[0] === 'JupyterLabDiff')
      .pop()![2];
  return { browser, setProvider };
}

describe('browser notebook diff plugin', () => {
  const nbdime = jest.fn();
  const other = jest.fn();

  afterEach(() => {
    registrations.splice(0).forEach(registration => registration.dispose());
    gitExtension.registerDiffProvider.mockClear();
    gitExtension.registerFallbackDiffProvider(null as any);
  });

  it('should register a provider without conflict support', async () => {
    await activate('nbdime');

    expect(gitExtension.registerDiffProvider).toHaveBeenCalledTimes(1);
    expect(gitExtension.registerDiffProvider).toHaveBeenCalledWith(
      'JupyterLabDiff',
      ['.ipynb'],
      expect.any(Function),
      { rank: -1, supportsConflicts: false }
    );
  });

  it('should be a fallback by default', async () => {
    gitExtension.registerDiffProvider('Nbdime', ['.ipynb'], nbdime);
    const { browser } = await activate('nbdime');
    expect(getDiffProvider('notebook.ipynb')).toBe(nbdime);

    registrations[0].dispose();
    expect(getDiffProvider('notebook.ipynb')).toBe(browser());

    gitExtension.registerDiffProvider('Other', ['.ipynb'], other);
    expect(getDiffProvider('notebook.ipynb')).toBe(other);
  });

  it('should have priority if the setting selects it', async () => {
    gitExtension.registerDiffProvider('Nbdime', ['.ipynb'], nbdime);
    const { browser } = await activate('jupyterlab-diff');
    gitExtension.registerDiffProvider('Other', ['.ipynb'], other);

    expect(getDiffProvider('notebook.ipynb')).toBe(browser());
    expect(getDiffProvider('notebook.ipynb', true, true)).toBe(other);
  });

  it('should follow the changes of the setting', async () => {
    gitExtension.registerDiffProvider('Nbdime', ['.ipynb'], nbdime);
    const { browser, setProvider } = await activate('nbdime');

    setProvider('jupyterlab-diff');
    setProvider('jupyterlab-diff');
    expect(gitExtension.registerDiffProvider).toHaveBeenCalledTimes(3);
    expect(getDiffProvider('notebook.ipynb')).toBe(browser());

    setProvider('nbdime');
    expect(getDiffProvider('notebook.ipynb')).toBe(nbdime);

    // Only one registration of the plugin stays.
    registrations[0].dispose();
    expect(getDiffProvider('notebook.ipynb')).toBe(browser());
    registrations[registrations.length - 1].dispose();
    expect(getDiffProvider('notebook.ipynb')).toBeUndefined();
  });

  it('should be a fallback if the settings do not load', async () => {
    const text = jest.fn();
    gitExtension.registerFallbackDiffProvider(text);
    const { browser } = await activate(null);

    expect(getDiffProvider('notebook.ipynb', true)).toBe(browser());
    expect(getDiffProvider('notebook.ipynb', true, true)).toBe(text);

    gitExtension.registerDiffProvider('Nbdime', ['.ipynb'], nbdime);
    expect(getDiffProvider('notebook.ipynb', true)).toBe(nbdime);
  });
});
