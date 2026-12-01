/**
 * Parsers for the outputs of the git2cpp commands.
 */

/**
 * Split an output in lines without the empty last line.
 */
function lines(output: string): string[] {
  const result = output.split('\n');
  if (result[result.length - 1] === '') {
    result.pop();
  }
  return result;
}

/**
 * Status of a file, as in `git status --short`.
 */
export interface IStatusFile {
  x: string;
  y: string;
  to: string;
  from: string;
}

/**
 * Result of `status --short --branch`.
 */
export interface IStatus {
  branch: string | null;
  remote: string | null;
  ahead: number;
  behind: number;
  files: IStatusFile[];
}

const BRANCH_STATUS =
  /^## (?<branch>.+?)(?:\.\.\.(?<remote>\S+?)(?: \[(?:ahead (?<ahead>\d+))?(?:, )?(?:behind (?<behind>\d+))?\])?)?$/;

/**
 * Parse the output of `status --short --branch`.
 */
export function parseStatus(output: string): IStatus {
  const status: IStatus = {
    branch: null,
    remote: null,
    ahead: 0,
    behind: 0,
    files: []
  };
  for (const line of lines(output)) {
    if (line.startsWith('## ')) {
      const groups = BRANCH_STATUS.exec(line)?.groups;
      if (groups) {
        status.branch =
          groups.branch === 'HEAD (no branch)' ? '(detached)' : groups.branch;
        status.remote = groups.remote ?? null;
        status.ahead = Number(groups.ahead ?? 0);
        status.behind = Number(groups.behind ?? 0);
      }
      continue;
    }
    if (line.length < 4) {
      continue;
    }
    const [x, y] = line;
    let to = line.slice(3);
    let from = to;
    if (x === 'R' || y === 'R') {
      const separator = to.indexOf(' -> ');
      if (separator !== -1) {
        from = to.slice(0, separator);
        to = to.slice(separator + 4);
      }
    }
    status.files.push({ x, y, to, from });
  }
  return status;
}

/**
 * Commit of the `log` output.
 */
export interface ILogCommit {
  commit: string;
  author: string;
  date: Date | null;
  message: string;
}

/**
 * Parse the default output of `log`.
 */
export function parseLog(output: string): ILogCommit[] {
  const commits: ILogCommit[] = [];
  let current: ILogCommit | null = null;
  let message: string[] = [];
  const flush = (): void => {
    if (current) {
      // A blank line separates the commits.
      while (message.length && message[message.length - 1] === '') {
        message.pop();
      }
      current.message = message.join('\n');
      commits.push(current);
    }
  };
  for (const line of lines(output)) {
    const header = /^commit ([0-9a-f]{40})(?: \(.*\))?$/.exec(line);
    if (header) {
      flush();
      current = { commit: header[1], author: '', date: null, message: '' };
      message = [];
    } else if (!current) {
      continue;
    } else if (line.startsWith('Author:\t') && !current.author) {
      // The email has no angle brackets: it is the last word.
      const author = line.slice('Author:\t'.length);
      const separator = author.lastIndexOf(' ');
      current.author = separator === -1 ? author : author.slice(0, separator);
    } else if (line.startsWith('Date:\t') && !current.date) {
      current.date = parseDate(line.slice('Date:\t'.length));
    } else if (line.startsWith('    ')) {
      message.push(line.slice(4));
    } else if (line === '' && message.length) {
      message.push('');
    }
  }
  flush();
  return commits;
}

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec'
];

/**
 * Parse a date such as `Tue Dec  1 08:30:34 2026 +0100`.
 */
export function parseDate(text: string): Date | null {
  const match =
    /^\w+ (\w+) +(\d+) (\d+):(\d+):(\d+) (\d+) ([+-])(\d{2})(\d{2})$/.exec(
      text.trim()
    );
  if (!match) {
    return null;
  }
  const [, month, day, hours, minutes, seconds, year, sign, offsetH, offsetM] =
    match;
  const offset = (sign === '-' ? -1 : 1) * (+offsetH * 60 + +offsetM);
  const utc = Date.UTC(
    +year,
    MONTHS.indexOf(month),
    +day,
    +hours,
    +minutes,
    +seconds
  );
  return new Date(utc - offset * 60000);
}

/**
 * Format a date as a relative time, like the `%ar` format of Git.
 */
export function relativeDate(date: Date, now = new Date()): string {
  const seconds = Math.max(
    0,
    Math.round((now.getTime() - date.getTime()) / 1000)
  );
  const units: [number, string][] = [
    [60, 'second'],
    [60, 'minute'],
    [24, 'hour'],
    [7, 'day'],
    [4.35, 'week'],
    [12, 'month'],
    [Infinity, 'year']
  ];
  let value = seconds;
  for (const [size, name] of units) {
    if (value < size) {
      const rounded = Math.floor(value);
      return `${rounded} ${name}${rounded === 1 ? '' : 's'} ago`;
    }
    value /= size;
  }
  return '';
}

/**
 * Line of `diff --numstat`.
 */
export interface INumstat {
  insertions: string;
  deletions: string;
  filename: string;
  isBinary: boolean;
}

/**
 * Parse the output of `diff --numstat`; the columns are padded with spaces.
 */
export function parseNumstat(output: string): INumstat[] {
  const result: INumstat[] = [];
  for (const line of lines(output)) {
    const match = /^(\d+|-)\s+(\d+|-)\s+(.+)$/.exec(line);
    if (match) {
      result.push({
        insertions: match[1],
        deletions: match[2],
        filename: match[3],
        isBinary: match[1] === '-' && match[2] === '-'
      });
    }
  }
  return result;
}

/**
 * Parse the output of `show-ref` to a map from reference name to commit.
 */
export function parseShowRef(output: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const line of lines(output)) {
    const match = /^([0-9a-f]{40}) (.+)$/.exec(line);
    if (match) {
      result.set(match[2], match[1]);
    }
  }
  return result;
}

/**
 * Parse the output of `config list`; the last value of an option wins.
 */
export function parseConfig(output: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of lines(output)) {
    const separator = line.indexOf('=');
    if (separator > 0) {
      result[line.slice(0, separator)] = line.slice(separator + 1);
    }
  }
  return result;
}

/**
 * Parse the output of `remote -v` to the fetch URL of each remote.
 */
export function parseRemotes(output: string): { name: string; url: string }[] {
  const result: { name: string; url: string }[] = [];
  for (const line of lines(output)) {
    const match = /^(\S+)\t(.+) \(fetch\)$/.exec(line);
    if (match) {
      result.push({ name: match[1], url: match[2] });
    }
  }
  return result;
}

/**
 * Parse the output of `stash list`.
 */
export function parseStashList(
  output: string
): { index: number; branch: string; message: string }[] {
  const result: { index: number; branch: string; message: string }[] = [];
  for (const line of lines(output)) {
    const match = /^stash@\{(\d+)\}: (?:WIP on|On) ([^:]+): (.*)$/.exec(line);
    if (match) {
      result.push({ index: +match[1], branch: match[2], message: match[3] });
    }
  }
  return result;
}

/**
 * Both sides of a file in a patch; null if the file is not on that side.
 */
export interface IPatchFile {
  oldPath: string | null;
  newPath: string | null;
  oldContent: string | null;
  newContent: string | null;
  isBinary: boolean;
}

/**
 * Decode a path of a patch header; Git quotes the paths with special bytes.
 */
export function unquotePath(path: string): string {
  if (!path.startsWith('"') || !path.endsWith('"')) {
    return path;
  }
  const bytes: number[] = [];
  const text = path.slice(1, -1);
  const escapes: Record<string, number> = {
    n: 10,
    t: 9,
    r: 13,
    a: 7,
    b: 8,
    f: 12,
    v: 11,
    '\\': 92,
    '"': 34
  };
  const encoder = new TextEncoder();
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '\\') {
      bytes.push(...encoder.encode(text[i]));
      continue;
    }
    const octal = /^[0-7]{3}/.exec(text.slice(i + 1));
    if (octal) {
      bytes.push(parseInt(octal[0], 8));
      i += 3;
    } else {
      bytes.push(escapes[text[i + 1]] ?? text.charCodeAt(i + 1));
      i += 1;
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/**
 * Parse the path of a `---` or `+++` patch line.
 */
function patchPath(text: string): string | null {
  const path = unquotePath(text.trim());
  return path === '/dev/null' ? null : path.slice(2);
}

/**
 * Parse a patch to the content of both sides of each file.
 *
 * The content is complete only if the patch has all the lines as context.
 */
export function parsePatch(patch: string): IPatchFile[] {
  const files: IPatchFile[] = [];
  const input = patch.split('\n');
  let file: IPatchFile | null = null;
  let i = 0;
  while (i < input.length) {
    const line = input[i++];
    if (line.startsWith('diff --git ')) {
      file = {
        oldPath: null,
        newPath: null,
        oldContent: null,
        newContent: null,
        isBinary: false
      };
      files.push(file);
    } else if (!file) {
      continue;
    } else if (line.startsWith('--- ')) {
      file.oldPath = patchPath(line.slice(4));
      file.oldContent = file.oldPath === null ? null : '';
    } else if (line.startsWith('+++ ')) {
      file.newPath = patchPath(line.slice(4));
      file.newContent = file.newPath === null ? null : '';
    } else if (line.startsWith('Binary files ')) {
      file.isBinary = true;
    } else if (line.startsWith('@@ ')) {
      const match = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
      let oldCount = Number(match?.[1] ?? 1);
      let newCount = Number(match?.[2] ?? 1);
      // The counts say where the hunk stops: a line of the file can look
      // like a patch header.
      let last = '';
      while (i < input.length && (oldCount > 0 || newCount > 0)) {
        const origin = input[i][0];
        const content = input[i].slice(1) + '\n';
        i++;
        if (origin === '\\') {
          trimNewline(file, last);
          continue;
        }
        last = origin;
        if (origin !== '+') {
          file.oldContent += content;
          oldCount--;
        }
        if (origin !== '-') {
          file.newContent += content;
          newCount--;
        }
      }
      if (input[i]?.startsWith('\\')) {
        trimNewline(file, last);
        i++;
      }
    }
  }
  return files;
}

/**
 * Remove the last newline of the sides that end with the given patch line.
 */
function trimNewline(file: IPatchFile, origin: string): void {
  if (origin !== '+' && file.oldContent) {
    file.oldContent = file.oldContent.replace(/\n$/, '');
  }
  if (origin !== '-' && file.newContent) {
    file.newContent = file.newContent.replace(/\n$/, '');
  }
}
