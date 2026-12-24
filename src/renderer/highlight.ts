import hljs from 'highlight.js/lib/common';

/** Where a command may start: a line, after a separator or a keyword, then any `NAME=value`. */
const AT_COMMAND = String.raw`(?<=(?:^|[|;(\x60{]|(?<![<>])&)[ \t]*(?:(?:if|then|elif|else|while|until|do|time|sudo|!)[ \t]+)*(?:[A-Za-z_]\w*=[^\s;|&]*[ \t]+)*)(?<!\\\n[ \t]*)`;
const WORD_END = String.raw`(?![^\s;|&()<>])`;

// Coloured as omp colours shell: command names, options, operators, keywords and strings. highlight.js's own
// grammar only knows the builtins, and paints them like types.
hljs.registerLanguage('bash', api => ({
  name: 'Bash',
  aliases: ['sh', 'zsh'],
  contains: [
    { scope: 'comment', match: /(?<![^\s;|&(])#.*$/ },
    { scope: 'string', begin: /'/, end: /'/ },
    { scope: 'string', begin: /"/, end: /"/, contains: [api.BACKSLASH_ESCAPE] },
    { begin: /<<-?\s*(?=['"]?\w+)/, starts: { contains: [api.END_SAME_AS_BEGIN({ scope: 'string', begin: /['"]?(\w+)['"]?/, end: /(\w+)/ })] } },
    { scope: 'variable', match: /\$\{[^}\n]*\}|\$(?:\w+|[@#?$!*-])/ },
    { match: /\\[\s\S]/ },
    { scope: 'keyword', match: new RegExp(`${AT_COMMAND}(?:if|then|elif|else|fi|for|while|until|do|done|case|esac|select|function)${WORD_END}`) },
    { scope: 'keyword', match: /(?<=(?:for|case|select)[ \t]+\S+[ \t]+)in(?!\S)/ },
    { scope: 'title.function', match: new RegExp(`${AT_COMMAND}[^\\s;|&()<>'"\\x60$#=\\\\{}-][^\\s;|&()<>'"\\x60$=\\\\]*${WORD_END}`) },
    { scope: 'operator', match: /(?<!\S)--?[A-Za-z0-9?][\w-]*/ },
    { scope: 'operator', match: /&&|\|\||;;|>>|[<>]&\d?|&>|[|&;<>]/ },
  ],
}));

export default hljs;
