/**
 * Whole-word/phrase matching shared by the topic, category and animal-racing
 * classifiers.
 *
 * The classifiers used to compile a fresh RegExp for every phrase against
 * every row, which is millions of compilations in a refresh. These helpers
 * keep the exact same whole-word semantics — an ASCII alphanumeric boundary on
 * both sides, case-insensitive — with precompiled terms and one token scan per
 * haystack.
 */

export interface TextIndex {
  readonly lower: string;
  tokens: Set<string> | null;
}

export interface CompiledTerm {
  /** Lowercased literal phrase. */
  readonly phrase: string;
  /** True when the phrase is a single ASCII alphanumeric word. */
  readonly single: boolean;
  /** ASCII alphanumeric runs inside the phrase, used as a cheap prefilter. */
  readonly tokens: readonly string[];
}

/** A set of phrases compiled for a single "does any term occur" regex test. */
export interface CompiledTermSet {
  readonly regex: RegExp;
}

export function indexText(text: string): TextIndex {
  return { lower: text.toLowerCase(), tokens: null };
}

function isAsciiAlnum(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 97 && code <= 122);
}

const TOKEN_PATTERN = /[a-z0-9]+/g;

function tokensOf(index: TextIndex): Set<string> {
  if (index.tokens) return index.tokens;
  const tokens = new Set<string>();
  const words = index.lower.match(TOKEN_PATTERN);
  if (words) {
    for (const word of words) tokens.add(word);
  }
  index.tokens = tokens;
  return tokens;
}

export interface TextIndexes {
  head: TextIndex;
  body: TextIndex;
}

/**
 * Index title and body for one event while scanning the body once (title is
 * its prefix in the usual case). A token cut by the body slice is added as the
 * partial word the old per-string regex would have seen. Falls back to
 * separate indexes if Unicode lowercasing changed the prefix relationship.
 */
export function indexTexts(head: string, body: string): TextIndexes {
  const headLower = head.toLowerCase();
  const bodyLower = body.toLowerCase();
  if (!bodyLower.startsWith(headLower)) {
    return {
      head: { lower: headLower, tokens: null },
      body: { lower: bodyLower, tokens: null },
    };
  }
  const headTokens = new Set<string>();
  const bodyTokens = new Set<string>();
  const headLen = headLower.length;
  const bodyLen = bodyLower.length;
  let i = 0;
  while (i < bodyLen) {
    if (isAsciiAlnum(bodyLower.charCodeAt(i))) {
      const start = i++;
      while (i < bodyLen && isAsciiAlnum(bodyLower.charCodeAt(i))) i++;
      const word = bodyLower.slice(start, i);
      bodyTokens.add(word);
      if (start < headLen) {
        headTokens.add(i <= headLen ? word : bodyLower.slice(start, headLen));
      }
    } else {
      i++;
    }
  }
  return {
    head: { lower: headLower, tokens: headTokens },
    body: { lower: bodyLower, tokens: bodyTokens },
  };
}

/** Precompile a phrase once. Lowercasing matches the old /i flag for our terms. */
export function compileTerm(term: string): CompiledTerm {
  const phrase = term.toLowerCase();
  const tokens: string[] = [];
  for (const match of phrase.matchAll(/[a-z0-9]+/g)) tokens.push(match[0]);
  return {
    phrase,
    single: tokens.length === 1 && tokens[0] === phrase,
    tokens,
  };
}

export function compileTerms(terms: readonly string[]): CompiledTerm[] {
  return terms.map(compileTerm);
}

/** Pick the longest token of a phrase as the indexing key. */
export function keyTokenOf(term: CompiledTerm): string | null {
  let key: string | null = null;
  for (const token of term.tokens) {
    if (key === null || token.length > key.length) key = token;
  }
  return key;
}

function escapeRegex(term: string): string {
  return term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Compile many phrases into the same whole-word alternation the old regexes used. */
export function compileTermSet(terms: readonly string[]): CompiledTermSet {
  const alternatives = terms.map(escapeRegex).sort((a, b) => b.length - a.length);
  return {
    regex: new RegExp(`(?:^|[^a-z0-9])(?:${alternatives.join('|')})(?:[^a-z0-9]|$)`, 'i'),
  };
}

/** The ASCII alphanumeric tokens of an indexed text, computed once. */
export function tokensIn(index: TextIndex): Set<string> {
  return tokensOf(index);
}

/** True when any phrase in `set` occurs in the indexed text. */
export function anyMentionIn(index: TextIndex, set: CompiledTermSet): boolean {
  return set.regex.test(index.lower);
}

/** True when any phrase in `set` occurs in a raw text string. */
export function anyMentionText(text: string, set: CompiledTermSet): boolean {
  return set.regex.test(text);
}

/**
 * True when `term` appears in `index` bounded by something other than an ASCII
 * letter or digit (or the ends of the text). Same result as the old
 * `(^|[^a-z0-9])escaped([^a-z0-9]|$)` regex with /i.
 */
export function mentionsIn(index: TextIndex, term: CompiledTerm): boolean {
  const tokens = tokensOf(index);
  if (term.single) return tokens.has(term.phrase);

  // Every ASCII word in a literal phrase match is also a maximal token of the
  // haystack, so a missing token rules out a match without searching the text.
  for (const token of term.tokens) {
    if (!tokens.has(token)) return false;
  }

  const haystack = index.lower;
  const needle = term.phrase;
  const { length } = needle;
  let at = haystack.indexOf(needle);
  while (at !== -1) {
    const beforeOk = at === 0 || !isAsciiAlnum(haystack.charCodeAt(at - 1));
    const end = at + length;
    const afterOk = end >= haystack.length || !isAsciiAlnum(haystack.charCodeAt(end));
    if (beforeOk && afterOk) return true;
    at = haystack.indexOf(needle, at + 1);
  }
  return false;
}
