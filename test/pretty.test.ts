import assert from 'node:assert/strict';
import { test } from 'node:test';
import { documentLanguage, formatCode, formattable, prettyOutput } from '../src/renderer/pretty.ts';

test('JSON output is indented, short values kept on a line, nothing re-encoded', () => {
  const long = 'x'.repeat(80);
  const { text, json } = prettyOutput(`{"id":12345678901234567890,"a":1,"a":[],"list":["p","q"],"o":{},"s":"${long} {,:}\\""}\n`);
  assert.equal(json, true);
  assert.equal(text, `{\n  "id": 12345678901234567890,\n  "a": 1,\n  "a": [],\n  "list": ["p", "q"],\n  "o": {},\n  "s": "${long} {,:}\\""\n}`);
});

test('only long JSON lines of mixed output are laid out', () => {
  const line = JSON.stringify({ name: 'y'.repeat(90) });
  const { text, json } = prettyOutput(`start {not json}\n[1,2]\n${line}\n[${'z'.repeat(90)}\ndone\n`);
  assert.equal(json, false);
  assert.equal(text, `start {not json}\n[1,2]\n{\n  "name": "${'y'.repeat(90)}"\n}\n[${'z'.repeat(90)}\ndone\n`);
});

test('output that is not JSON, or too deep to lay out, stays as sent', () => {
  for (const output of ['', '{"a":1', 'plain', '['.repeat(50_000) + ']'.repeat(50_000)]) {
    assert.deepEqual(prettyOutput(output), { text: output, json: false });
  }
});

test('dense JavaScript with await and return is formatted; readable or broken code is left alone', async () => {
  const code = `const value: number = await load(); if (value) { return ${JSON.stringify('v'.repeat(100))}; }`;
  assert.equal(formattable(code, 'js', 100), true);
  assert.equal(formattable(code, 'js', 200), false);
  assert.equal(formattable(code, 'rust', 100), false);
  assert.equal(formattable(code, 'constructor', 100), false);
  assert.match(await formatCode(code, 'js'), /^const value: number = await load\(\);\nif \(value\) \{\n {2}return/);
  const broken = `const = ${'b'.repeat(120)}(`;
  assert.equal(await formatCode(broken, 'js'), broken);
});

test('every supported language has a formatter that works', async () => {
  const samples: Record<string, string> = {
    py: 'x = await f(); y = 2',
    go: 'package main\nfunc main() { a := 1; b := a; _ = b }',
    c: 'int main() { int a = 1; return a; }',
    cpp: 'struct A { int x; int y; };',
    java: 'class A { void f() { g(); h(); } }',
    cs: 'class A { void F() { G(); H(); } }',
    sh: 'a=1; echo $a',
    sql: 'select a from t where b = 1',
    css: 'a{color:red;top:0}',
    scss: 'a{b{color:red}}',
    less: 'a{b{color:red}}',
    html: '<div><p>one</p><p>two</p></div>',
    vue: '<template><div><p>one</p></div></template>',
    xml: '<a><b>one</b><c/></a>',
    yaml: 'a: {b: 1,   c: 2}\nd:    3',
    graphql: 'query { a { b c } }',
    json: '{"a":"' + 'x'.repeat(90) + '"}',
    tsx: 'const a = <p>one</p>; const b = 2;',
  };
  for (const [language, code] of Object.entries(samples)) {
    const result = await formatCode(code, language);
    assert.notEqual(result, code, language);
    assert.ok(result.includes('\n'), language);
  }
});

test('only output that is a whole markup document counts as one', () => {
  assert.equal(documentLanguage('<!DOCTYPE html><p>'), 'html');
  assert.equal(documentLanguage('\n<?xml version="1.0"?><a/>'), 'xml');
  assert.equal(documentLanguage('<svg viewBox="0 0 1 1"/>'), 'xml');
  assert.equal(documentLanguage('<anonymous> threw\n<html>'), undefined);
});
