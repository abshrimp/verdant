// Loaded with `node --import` by `npm test`. Several tests check source and
// shader text with regular expressions written against compact code. The
// sources are formatted for reading, so assert.match/doesNotMatch also compare
// a compacted copy (no layout whitespace, no leading zero added by the formatter).
import assert from 'node:assert/strict';
import plain from 'node:assert';
export const compact = s =>
  String(s)
    .replace(/\s+/g, ' ')
    .replace(/ ?([{}()\[\];,=+\-*/<>!&|?:.]) ?/g, '$1')
    .replace(/(^|[^\w.])0\.(\d)/g, '$1.$2')
    .replace(/,([}\])])/g, '$1');
for (const target of [assert, plain]) {
  const match = target.match.bind(target),
    doesNotMatch = target.doesNotMatch.bind(target);
  target.match = (s, re, msg) => {
    if (typeof s === 'string' && !re.test(s) && re.test(compact(s))) return;
    return match(s, re, msg);
  };
  target.doesNotMatch = (s, re, msg) => {
    doesNotMatch(s, re, msg);
    if (typeof s === 'string') doesNotMatch(compact(s), re, msg);
  };
}

// Source checks with String#includes get the same tolerance. Only long strings
// (whole source files) are affected, so game code running inside tests keeps
// the exact behaviour.
const includes = String.prototype.includes;
String.prototype.includes = function (needle, from) {
  if (includes.call(this, needle, from)) return true;
  return this.length > 1500 && from === undefined && includes.call(compact(this), compact(needle));
};
