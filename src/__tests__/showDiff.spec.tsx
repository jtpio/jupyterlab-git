import { JupyterFrontEnd } from '@jupyterlab/application';
import { CodeMirrorEditorFactory } from '@jupyterlab/codemirror';
import { nullTranslator } from '@jupyterlab/translation';
import { CommandRegistry } from '@lumino/commands';
import { PromiseDelegate } from '@lumino/coreutils';
import { IDisposable } from '@lumino/disposable';
import { Widget } from '@lumino/widgets';
import 'jest';
import { addCommands } from '../commandsAndMenu';
import { DiffModel } from '../components/diff/model';
import * as git from '../git';
import { GitExtension } from '../model';
import { CommandIDs, Git } from '../tokens';
import { defaultMockedResponses, mockedRequestAPI } from './utils';

jest.mock('../git');

describe('git:show-diff', () => {
  const mockGit = git as jest.Mocked<typeof git>;
  let commands: CommandRegistry;
  let model: GitExtension;
  let registration: IDisposable | null = null;
  const shell = {
    activateById: jest.fn(),
    add: jest.fn(),
    widgets: jest.fn(() => [][Symbol.iterator]()),
    _dockPanel: { tabBars: () => [][Symbol.iterator]() }
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockGit.requestAPI.mockImplementation(
      mockedRequestAPI({ responses: { ...defaultMockedResponses } }) as any
    );

    commands = new CommandRegistry();
    const app = { commands, shell, serviceManager: { serverSettings: {} } };
    model = new GitExtension(app as any);
    addCommands(
      app as any as JupyterFrontEnd,
      model,
      new CodeMirrorEditorFactory(),
      null as any,
      null as any,
      nullTranslator
    );
  });

  afterEach(() => {
    registration?.dispose();
    model.dispose();
  });

  it('should return no tab if the tab closes during the load', async () => {
    // Given
    const loaded = new PromiseDelegate<Git.Diff.IDiffWidget>();
    registration = model.registerDiffProvider(
      'Slow',
      ['.slow'],
      () => loaded.promise
    );
    const opened = commands.execute(CommandIDs.gitShowDiff, {
      model: new DiffModel({
        challenger: {
          content: () => Promise.resolve(''),
          label: 'def',
          source: 'def'
        },
        reference: {
          content: () => Promise.resolve(''),
          label: 'abc',
          source: 'abc'
        },
        filename: 'file.slow',
        repositoryPath: 'path'
      }),
      isText: true
    } as any);
    const tab = shell.add.mock.calls[0][0] as Widget;

    // When
    tab.dispose();
    const widget = new Widget();
    loaded.resolve(widget as any as Git.Diff.IDiffWidget);

    // Then
    await expect(opened).resolves.toBeNull();
    expect(widget.isDisposed).toBe(true);
  });
});
