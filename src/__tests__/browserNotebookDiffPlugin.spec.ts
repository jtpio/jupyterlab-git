import { Signal } from '@lumino/signaling';
import 'jest';
import plugins from '../index';
import { getDiffProvider } from '../model';

jest.mock('../model', () => ({
  ...jest.requireActual('../model'),
  getDiffProvider: jest.fn()
}));

const plugin = plugins.find(
  candidate => candidate.id === '@jupyterlab/git:browser-notebook-diff'
)!;

/**
 * Activate the plugin with a mocked application and mocked settings.
 */
async function activate(options: {
  provider: string;
  hasOtherProvider: boolean;
}) {
  const registration = { dispose: jest.fn() };
  const gitExtension = {
    registerDiffProvider: jest.fn().mockReturnValue(registration)
  };
  const settings = {
    composite: { notebookDiffProvider: options.provider },
    changed: new Signal<any, void>({})
  };
  (getDiffProvider as jest.Mock).mockReturnValue(
    options.hasOtherProvider ? jest.fn() : undefined
  );
  await plugin.activate(
    null as any,
    gitExtension,
    null, // renderMime
    null, // editorServices
    { load: jest.fn().mockResolvedValue(settings) }
  );
  const setProvider = (provider: string): void => {
    settings.composite.notebookDiffProvider = provider;
    settings.changed.emit();
  };
  return { gitExtension, registration, setProvider };
}

describe('browser notebook diff plugin', () => {
  it('should not register the provider by default', async () => {
    const { gitExtension } = await activate({
      provider: 'nbdime',
      hasOtherProvider: true
    });

    expect(gitExtension.registerDiffProvider).not.toHaveBeenCalled();
  });

  it('should register the provider if the setting selects it', async () => {
    const { gitExtension } = await activate({
      provider: 'jupyterlab-diff',
      hasOtherProvider: true
    });

    expect(gitExtension.registerDiffProvider).toHaveBeenCalledTimes(1);
    expect(gitExtension.registerDiffProvider).toHaveBeenCalledWith(
      'JupyterLabDiff',
      ['.ipynb'],
      expect.any(Function),
      { supportsConflicts: false }
    );
  });

  it('should register the provider if there is no other notebook diff provider', async () => {
    const { gitExtension, registration, setProvider } = await activate({
      provider: 'nbdime',
      hasOtherProvider: false
    });

    expect(gitExtension.registerDiffProvider).toHaveBeenCalledTimes(1);

    setProvider('jupyterlab-diff');
    setProvider('nbdime');
    expect(gitExtension.registerDiffProvider).toHaveBeenCalledTimes(1);
    expect(registration.dispose).not.toHaveBeenCalled();
  });

  it('should follow the changes of the setting', async () => {
    const { gitExtension, registration, setProvider } = await activate({
      provider: 'nbdime',
      hasOtherProvider: true
    });

    setProvider('jupyterlab-diff');
    setProvider('jupyterlab-diff');
    expect(gitExtension.registerDiffProvider).toHaveBeenCalledTimes(1);
    expect(registration.dispose).not.toHaveBeenCalled();

    setProvider('nbdime');
    expect(registration.dispose).toHaveBeenCalledTimes(1);

    setProvider('jupyterlab-diff');
    expect(gitExtension.registerDiffProvider).toHaveBeenCalledTimes(2);
  });
});
