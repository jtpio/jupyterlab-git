import {
  parseConfig,
  parseDate,
  parseLog,
  parseNumstat,
  parsePatch,
  parseRemotes,
  parseShowRef,
  parseStashList,
  parseStatus,
  relativeDate,
  unquotePath
} from '../parsers';

describe('parsers', () => {
  describe('parseStatus', () => {
    it('should parse the branch and the tracking information', () => {
      expect(
        parseStatus('## main...origin/main [ahead 1, behind 2]\n')
      ).toEqual({
        branch: 'main',
        remote: 'origin/main',
        ahead: 1,
        behind: 2,
        files: []
      });
      expect(parseStatus('## main...origin/main [behind 3]\n').behind).toBe(3);
      expect(parseStatus('## main...origin/main\n').remote).toBe('origin/main');
      expect(parseStatus('## main\n').remote).toBeNull();
    });

    it('should name a detached HEAD as the server does', () => {
      expect(parseStatus('## HEAD (no branch)\n').branch).toBe('(detached)');
    });

    it('should parse the files', () => {
      const status = parseStatus(
        "## master\nMM renamed.txt\n D uni çé 日本.txt\nR  a.txt -> b c.txt\n?? it's new.txt\n?? sub/\n"
      );
      expect(status.files).toEqual([
        { x: 'M', y: 'M', to: 'renamed.txt', from: 'renamed.txt' },
        { x: ' ', y: 'D', to: 'uni çé 日本.txt', from: 'uni çé 日本.txt' },
        { x: 'R', y: ' ', to: 'b c.txt', from: 'a.txt' },
        { x: '?', y: '?', to: "it's new.txt", from: "it's new.txt" },
        { x: '?', y: '?', to: 'sub/', from: 'sub/' }
      ]);
    });
  });

  describe('parseLog', () => {
    it('should parse the commits', () => {
      const commits = parseLog(
        [
          'commit cfcb668aef680e7da4189912efa73f00e50d2d4e (HEAD -> master, tag: v1)',
          'Author:\tA B a@b.c',
          'Date:\tTue Dec  1 08:30:35 2026 +0000',
          '',
          '    rename',
          '',
          'commit 55b3f6c5a4399e7823929ec992835d2d5c2f5cb7',
          'Author:\tJane jane@example.com',
          'Date:\tTue Dec  1 09:30:34 2026 +0100',
          '',
          '    subject',
          '    ',
          '    body with commit 55b3f6c5a4399e7823929ec992835d2d5c2f5cb7',
          ''
        ].join('\n')
      );
      expect(commits).toEqual([
        {
          commit: 'cfcb668aef680e7da4189912efa73f00e50d2d4e',
          author: 'A B',
          date: new Date('2026-12-01T08:30:35Z'),
          message: 'rename'
        },
        {
          commit: '55b3f6c5a4399e7823929ec992835d2d5c2f5cb7',
          author: 'Jane',
          date: new Date('2026-12-01T08:30:34Z'),
          message:
            'subject\n\nbody with commit 55b3f6c5a4399e7823929ec992835d2d5c2f5cb7'
        }
      ]);
    });

    it('should return no commit for a branch without commit', () => {
      expect(
        parseLog(
          "fatal: your current branch 'main' does not have any commits yet\n"
        )
      ).toEqual([]);
    });
  });

  describe('dates', () => {
    it('should reject a text that is not a date', () => {
      expect(parseDate('yesterday')).toBeNull();
    });

    it('should format a relative date', () => {
      const now = new Date('2026-12-01T12:00:00Z');
      const ago = (seconds: number): string =>
        relativeDate(new Date(now.getTime() - seconds * 1000), now);
      expect(ago(1)).toBe('1 second ago');
      expect(ago(90)).toBe('1 minute ago');
      expect(ago(3 * 3600)).toBe('3 hours ago');
      expect(ago(2 * 86400)).toBe('2 days ago');
      expect(ago(400 * 86400)).toBe('1 year ago');
    });
  });

  it('should parse the numstat columns that are padded with spaces', () => {
    expect(
      parseNumstat(
        '1       0       renamed.txt\n-       -       an image.png\n'
      )
    ).toEqual([
      {
        insertions: '1',
        deletions: '0',
        filename: 'renamed.txt',
        isBinary: false
      },
      {
        insertions: '-',
        deletions: '-',
        filename: 'an image.png',
        isBinary: true
      }
    ]);
  });

  it('should parse the references, the configuration and the remotes', () => {
    expect(
      parseShowRef(
        '12c1a0d69a0daaba5a6e7c755ee63197a65ab259 refs/heads/feature/x\n'
      ).get('refs/heads/feature/x')
    ).toBe('12c1a0d69a0daaba5a6e7c755ee63197a65ab259');
    expect(
      parseConfig(
        'core.filemode=true\nuser.name=Jane = Doe\ncore.filemode=false\n'
      )
    ).toEqual({ 'core.filemode': 'false', 'user.name': 'Jane = Doe' });
    expect(
      parseRemotes(
        'origin\thttps://example.com/repo (fetch)\norigin\thttps://example.com/repo (push)\n'
      )
    ).toEqual([{ name: 'origin', url: 'https://example.com/repo' }]);
  });

  it('should parse the stashes', () => {
    expect(
      parseStashList(
        'stash@{0}: On master: my stash\nstash@{1}: WIP on feat: 1a2b3c4 subject\n'
      )
    ).toEqual([
      { index: 0, branch: 'master', message: 'my stash' },
      { index: 1, branch: 'feat', message: '1a2b3c4 subject' }
    ]);
  });

  describe('parsePatch', () => {
    it('should give both sides of a changed file', () => {
      const [file] = parsePatch(
        [
          'diff --git a/a.txt b/a.txt',
          'index ce01362..2227cdd 100644',
          '--- a/a.txt',
          '+++ b/a.txt',
          '@@ -1,3 +1,3 @@',
          ' one',
          '-two',
          '+TWO',
          ' ',
          ''
        ].join('\n')
      );
      expect(file.oldPath).toBe('a.txt');
      expect(file.oldContent).toBe('one\ntwo\n\n');
      expect(file.newContent).toBe('one\nTWO\n\n');
    });

    it('should keep a file without newline at the end', () => {
      const [file] = parsePatch(
        [
          'diff --git a/a.txt b/a.txt',
          '--- a/a.txt',
          '+++ b/a.txt',
          '@@ -1 +1 @@',
          '-old',
          '\\ No newline at end of file',
          '+new',
          '\\ No newline at end of file',
          ''
        ].join('\n')
      );
      expect(file.oldContent).toBe('old');
      expect(file.newContent).toBe('new');
    });

    it('should not read the lines of a file as patch headers', () => {
      const [file] = parsePatch(
        [
          'diff --git a/a.patch b/a.patch',
          '--- a/a.patch',
          '+++ b/a.patch',
          '@@ -1,2 +1,3 @@',
          ' diff --git a/x b/x',
          ' --- a/x',
          '+++ b/x',
          ''
        ].join('\n')
      );
      expect(file.oldContent).toBe('diff --git a/x b/x\n--- a/x\n');
      expect(file.newContent).toBe('diff --git a/x b/x\n--- a/x\n++ b/x\n');
    });

    it('should parse deleted, quoted and binary files', () => {
      const files = parsePatch(
        [
          'diff --git "a/uni \\303\\247.txt" "b/uni \\303\\247.txt"',
          'deleted file mode 100644',
          '--- "a/uni \\303\\247.txt"',
          '+++ /dev/null',
          '@@ -1 +0,0 @@',
          '-y',
          'diff --git a/i.png b/i.png',
          'Binary files a/i.png and b/i.png differ',
          ''
        ].join('\n')
      );
      expect(files[0].oldPath).toBe('uni ç.txt');
      expect(files[0].oldContent).toBe('y\n');
      expect(files[0].newPath).toBeNull();
      expect(files[0].newContent).toBeNull();
      expect(files[1].isBinary).toBe(true);
    });
  });

  it('should decode a quoted path', () => {
    expect(unquotePath('plain.txt')).toBe('plain.txt');
    expect(unquotePath('"a\\tb \\346\\227\\245\\"q\\".txt"')).toBe(
      'a\tb 日"q".txt'
    );
  });
});
