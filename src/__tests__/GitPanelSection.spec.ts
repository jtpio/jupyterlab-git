import { Widget } from '@lumino/widgets';
import 'jest';
import type { IGitPanelProps } from '../components/GitPanel';
import { ISettingRegistry } from '@jupyterlab/settingregistry';
import { nullTranslator } from '@jupyterlab/translation';
import { CommandRegistry } from '@lumino/commands';
import { Signal } from '@lumino/signaling';
import { GitSidebar } from '../sidebar';
import { GitPanelSection } from '../widgets/GitPanelSection';
import { GitWidget } from '../widgets/GitWidget';

jest.mock('../components/GitPanel', () => {
  const React = require('react');
  return {
    GitPanel: (props: IGitPanelProps) =>
      React.createElement('div', null, props.contentMode)
  };
});

function flush(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve));
}

describe('GitPanelSection', () => {
  let props: IGitPanelProps;
  let section: GitPanelSection;

  beforeEach(() => {
    props = {
      contentMode: 'history',
      model: { refresh: jest.fn().mockResolvedValue(undefined) }
    } as unknown as IGitPanelProps;
    section = new GitPanelSection(props);
  });

  afterEach(() => {
    section.dispose();
  });

  it('loads the panel the first time it is displayed', async () => {
    section.hide();
    Widget.attach(section, document.body);
    await flush();
    expect(section.widgets).toHaveLength(0);
    expect(props.model.refresh).not.toHaveBeenCalled();

    section.show();
    await flush();
    expect(section.widgets).toHaveLength(1);
    expect(props.model.refresh).toHaveBeenCalledTimes(1);

    section.hide();
    section.show();
    await flush();
    expect(section.widgets).toHaveLength(1);
    expect(props.model.refresh).toHaveBeenCalledTimes(2);
  });

  it('loads the panel when attached to a displayed panel', async () => {
    Widget.attach(section, document.body);
    await flush();

    expect(section.widgets).toHaveLength(1);
    expect(props.model.refresh).toHaveBeenCalledTimes(1);
  });

  it('leaves the refresh to the Git panel', async () => {
    const model = {
      pathRepository: null,
      repositoryChanged: new Signal({}),
      refresh: props.model.refresh
    };
    const sidebar = new GitSidebar();
    sidebar.registerSection({ id: 'history', widget: section });
    const panel = new GitWidget(
      model as any,
      { composite: {} } as unknown as ISettingRegistry.ISettings,
      new CommandRegistry(),
      nullTranslator.load('jupyterlab_git'),
      sidebar,
      null,
      null
    );
    Widget.attach(panel, document.body);
    await flush();
    expect(section.widgets).toHaveLength(1);
    const calls = (model.refresh as jest.Mock).mock.calls.length;

    section.hide();
    section.show();
    await flush();
    expect(model.refresh).toHaveBeenCalledTimes(calls);

    panel.dispose();
    sidebar.dispose();
  });
});
