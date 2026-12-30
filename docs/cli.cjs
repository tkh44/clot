'use strict';

// Generate the embedded help and the manual together. The CLI needs no
// Node runtime or project files to print either form of --help.
const fs = require('node:fs');
const { join } = require('node:path');
const commands = {
  clot: 'Run Clot tests once in one Node process. Filter by part of a file path.',
  node: 'Run node:test suites in fresh processes by default.',
  list: 'List node:test files without loading them.',
  watch: 'Run node:test suites again when files change.',
};
const aliases = { fast: 'clot', run: 'node' };
const defaults = {
  root: '.',
  timeoutMs: 120000,
  engine: 'fresh',
  jobs: 'floor(cpus / 2), clamped to 1..16',
  resident: 6,
  repeat: 1,
  reuse: { jobs: 1, maxJobs: 16, maxRequests: 128, recycleMiB: { single: 128, parallel: 256 } },
};
const exitCodes = {
  0: 'Success, including help or a nonempty file list.',
  1: 'Test failure or incomplete execution.',
  2: 'Invalid input, empty selection or runner error.',
};
const execution = ['clot', 'node', 'watch'];
const groups = [
  [
    'Selection and output',
    Object.keys(commands),
    [
      ['--root DIR', 'Search from DIR (default current directory).'],
      [
        '-t REGEX',
        'Match test names at run time.',
        'Listing does not load cases or apply this filter.',
        execution,
      ],
      [
        '--include GLOB',
        'Replace the default file patterns.',
        'Quote globs to prevent shell expansion.',
      ],
      ['--exclude GLOB', 'Omit matching paths, even when included.'],
      ['--first TEXT', 'Prioritize paths containing TEXT.'],
      ['--exclusive TEXT', 'Run matching files alone at the end.'],
      ['--fresh TEXT', 'Give matching files a fresh worker or process.', '', execution],
      [
        '-j N',
        'Parallel slots, 1..256. Reuse defaults to one.',
        'Parallel modes use half the CPU count rounded down, clamped to 1..16. With --reuse, N is 1..16. Plain clot runs its ordinary files sequentially.',
        execution,
      ],
      [
        '--timeout-ms N',
        'Deadline in ms, 1..86400000 (default 120000).',
        'For a single Clot run this covers the whole process. Sessions time startup and each run separately. Waiting for input is free. Node suites use worker deadlines.',
        execution,
      ],
      [
        '--json',
        'Write plans or reports to stdout.',
        'Use --help --json for the complete CLI reference without running tests.',
      ],
      [
        '--verbose',
        'Show captured output for passing jobs.',
        'Unavailable in Clot sessions.',
        execution,
      ],
      ['-h, --help', 'Print help and exit.'],
    ],
  ],
  [
    'Clot tests',
    ['clot'],
    [
      ['--list', 'List matching JS and TS files without loading.'],
      [
        '--session',
        'Press Enter to run in a fresh process. q quits.',
        'Sessions reject --list and --verbose.',
      ],
      [
        '--reuse',
        'Keep a native session warm. Implies --session.',
        'Requires the native build. Incompatible with --pool and --isolate.',
      ],
      [
        '--recycle-mib N',
        'Reuse growth in MiB (128 single, 256 parallel).',
        'Defaults to 128 MiB for one isolate and 256 MiB for multiple isolates.',
      ],
      ['--pool', 'Share a worker across files in each slot.', 'Incompatible with --isolate.'],
      ['--isolate', 'Start a fresh worker for each file.'],
      ['--prewarm', 'Prepare workers ahead of time with --isolate.'],
    ],
  ],
  [
    'Node options',
    ['node', 'watch', 'list'],
    [
      [
        '--related FILE',
        'Follow literal filename references.',
        'The search can miss dynamic and extensionless imports.',
      ],
      [
        '--engine NAME',
        'fresh (default), shared, pool or embedded.',
        'Fresh starts a process per file. Shared reuses threads across files. Pool and embedded keep eligible CommonJS files resident. Embedded requires the native build.',
        ['node', 'watch'],
      ],
      [
        '--resident N',
        'Mixed pool or embedded slots, 0..16 (default 6).',
        'This cap applies to mixed plans only.',
        ['node', 'watch'],
      ],
      [
        '--changed',
        'Watch affected files with --engine shared.',
        'Incompatible with --related. Partial reports set partial to true.',
        ['watch'],
      ],
      ['--repeat N', 'Run 1..10000 rounds. Stop on failure.', 'Defaults to one round.', ['node']],
      [
        '--profile DIR',
        'Create DIR for an HTML report and traces.',
        'DIR must not exist. The report may contain paths and test names.',
        ['node'],
      ],
      [
        '--cpu TEXT',
        'Sample matching paths with --profile.',
        'Use a quoted "*" for all paths.',
        ['node'],
      ],
      [
        '--shards FILE',
        'Load a split plan with --engine shared.',
        'Requires an unfiltered test name selection.',
        ['node'],
      ],
    ],
  ],
];
const repeatable = ['--include', '--exclude', '--first', '--exclusive', '--fresh', '--cpu'];
const constraints = {
  '-j': { min: 1, max: 256 },
  '--timeout-ms': { min: 1, max: 86400000 },
  '--recycle-mib': { min: 1, max: 512, requires: ['--reuse'] },
  '--resident': { min: 0, max: 16 },
  '--repeat': { min: 1, max: 10000 },
  '--engine': { choices: ['fresh', 'shared', 'pool', 'embedded'] },
  '--session': { conflicts: ['--list', '--verbose'] },
  '--reuse': { implies: ['--session'], conflicts: ['--pool', '--isolate'] },
  '--isolate': { conflicts: ['--pool'] },
  '--prewarm': { requires: ['--isolate'] },
  '--changed': { requires: ['--engine shared'], conflicts: ['--related'] },
  '--shards': { requires: ['--engine shared'], conflicts: ['-t'] },
  '--cpu': { requires: ['--profile'] },
};
const options = groups.flatMap(([group, commands, rows]) =>
  rows.map(([usage, summary, detail = '', applies = commands]) => ({
    group,
    usage,
    flags: usage.match(/--?[a-z-]+/g),
    argument: usage.match(/ [A-Z]+$/)?.[0].trim() ?? null,
    ...constraints[usage.split(' ')[0]],
    commands: applies,
    repeatable: repeatable.includes(usage.split(' ')[0]),
    summary,
    detail,
  }))
);
const examples = {
  clot: ['clot', 'clot port -t "opens"', 'clot --list --json', 'clot --reuse'],
  node: [
    'clot node --root ../app',
    'clot node --engine shared -j 4',
    'clot node --profile out --cpu "*"',
  ],
  list: ['clot list --json', 'clot list --include "test/**/*.js"'],
  watch: ['clot watch parser', 'clot watch --engine shared --changed'],
};
const protocol = {
  stdout: 'One JSON object per line with --json. Diagnostics use stderr.',
  list: 'parallel and exclusive contain relative file paths.',
  clot: 'files, passed, failed, skipped and rows. Counts refer to cases.',
  node: 'jobs, tests, failed, skipped and rows. failed counts jobs.',
  session:
    'Wait for {"ready":true}, send run followed by a newline, read one report, then wait for ready again. Send q followed by a newline to quit. EOF before a requested report means failure.',
};
function help(command) {
  const lines = [
    'clot' + (command === 'clot' ? '' : ' ' + command) + ' [path substring] [options]',
    commands[command],
    '',
    'Examples',
    ...examples[command].map((x) => '  ' + x),
  ];
  for (const [title] of groups) {
    const rows = options.filter((o) => o.group === title && o.commands.includes(command));
    if (!rows.length) continue;
    lines.push(
      '',
      title,
      ...rows.map(
        (o) =>
          '  ' +
          o.usage.padEnd(19) +
          (o.usage === '-j N' && command !== 'clot'
            ? 'Slots, 1..256 (default half the CPUs, 1..16).'
            : o.summary)
      )
    );
  }
  if (command === 'clot')
    lines.push(
      '',
      'Run and profile node:test suites',
      '  clot node --help   Run existing Node tests.',
      '  clot list --help   Preview the Node file plan.',
      '  clot watch --help  Rerun Node tests on changes.'
    );
  lines.push(
    '',
    'Exit codes    0 success    1 failure    2 invalid, empty or runner error',
    'Reference     man clot     clot --help --json'
  );
  return lines.join('\n');
}
const reference = {
  schemaVersion: 1,
  commands,
  positional: {
    name: 'path',
    required: false,
    match: 'case-sensitive substring of relative file path',
  },
  aliases,
  defaults,
  options,
  examples,
  exitCodes,
  protocol,
};
const blood =
  [
    'namespace clot',
    '',
    '// Generated by node docs/cli.cjs. Edit that file and regenerate.',
    ...Object.keys(commands).map(
      (k) => 'priv const HELP_' + k.toUpperCase() + ': str = """\n' + help(k) + '\n"""'
    ),
    'priv const HELP_JSON: str = ' + JSON.stringify(JSON.stringify(reference)),
  ].join('\n') + '\n';
// Keep option names intact even when the pager enables hyphenation.
const escape = (text) => text.replace(/--[a-z-]+/g, '\\%$&').replaceAll('-', '\\-');
const man = [
  '.TH CLOT 1 "" "Clot" "User Commands"',
  '.nh',
  '.ad l',
  '.SH NAME',
  'clot \\- run JavaScript and TypeScript tests',
  '.SH SYNOPSIS',
];
for (const k of Object.keys(commands))
  man.push('.B clot' + (k === 'clot' ? '' : ' ' + k), '[path substring] [options]', '.br');
function section(name, ...lines) {
  man.push(
    '.SH ' + name,
    ...lines.flatMap((line, i) => (i ? ['.PP', escape(line)] : [escape(line)]))
  );
}
function entry(term, description) {
  man.push('.TP', '.B ' + escape(term), escape(description));
}
section(
  'DESCRIPTION',
  'With no command, clot runs tests importing "clot" once and exits. The optional argument matches a case-sensitive substring of a relative file path. Combine it with -t to narrow the test names.'
);
for (const [key, value] of Object.entries(commands))
  entry(key === 'clot' ? key : 'clot ' + key, value);
section('EXAMPLES');
man.push('.nf', ...Object.values(examples).flat().map(escape), '.fi');
for (const [group] of groups) {
  section(group.toUpperCase());
  for (const o of options.filter((o) => o.group === group)) {
    const scope =
      o.commands.length === 1 && o.commands[0] !== 'clot' ? ' (clot ' + o.commands[0] + ')' : '';
    entry(
      o.usage + scope,
      [o.summary, o.detail, o.repeatable ? 'Repeatable.' : ''].filter(Boolean).join(' ')
    );
  }
}
section(
  'FILES',
  'Clot searches recursively for *.test.* and *.spec.* with js, mjs, cjs, ts, mts or cts extensions. The node, list and watch commands select JavaScript only. Discovery skips hidden entries, symlinks, node_modules, dist, build, coverage and profiles.'
);
entry(
  'clot.json',
  'Optional file in the project root. Keys include, exclude, first, fresh and exclusive accept arrays of strings. Unknown keys fail. Command-line includes replace configured includes. Other rules accumulate. In glob patterns, * matches within a segment and ** matches complete path segments.'
);
section(
  'SESSIONS',
  'Each Enter or run line triggers discovery and execution. Send q or close stdin to return the last status, initially zero. A failed assertion permits another run. A missing report or timeout ends the session.',
  'With --reuse, local modules reload but installed packages, listeners and nested mutations can survive. TypeScript entry files get fresh workers. Use --fresh for files that need native addons or exit hooks.',
  'The host restarts after 128 requests or the configured RSS growth above startup, whichever comes first. Memory checks occur between runs. A single run can exceed the threshold.'
);
section(
  'AUTOMATION',
  'clot --help --json prints one reference object with schemaVersion, commands, positional, aliases, defaults, options, examples, exitCodes and protocol. It does not discover or run tests.',
  protocol.stdout,
  'Check exit status even when stdout is empty. A failed assertion may still produce a complete report.'
);
for (const [k, line] of Object.entries(protocol).slice(1)) entry(k, line);
section('EXIT STATUS');
for (const [n, line] of Object.entries(exitCodes)) entry(n, line);
section(
  'COMPATIBILITY',
  'clot fast is an alias for clot. clot run is an alias for clot node. Node-specific options such as --engine and --profile select the Node runner when the command is omitted.'
);
section(
  'REQUIREMENTS',
  'Keep native/ beside the executable. TypeScript requires the Oxc dependencies from npm ci --ignore-scripts. Build --reuse and the embedded engine with ./native/build.sh on Linux using C++20 and headers matching Node. NODE_INCLUDE overrides the header directory.'
);
section('SEE ALSO', 'node(1)');
for (const [name, text] of [
  ['src/help.blood', blood],
  ['man/clot.1', man.join('\n') + '\n'],
]) {
  const file = join(__dirname, '..', name);
  if (process.argv.includes('--check')) {
    if (fs.readFileSync(file, 'utf8') !== text)
      throw Error(name + ' is stale. Run node docs/cli.cjs');
  } else fs.writeFileSync(file, text);
}
