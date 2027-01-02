// The ONE reader of a client's env file (deploy/.env). scripts/client-preflight.mjs and scripts/deploy.sh (through env-get.mjs) both
// use it, and the contract below is the subset of the dotenv format on which they AND `docker compose --env-file` give the same answer
// (measured against Docker Compose v5.8.1, see tests/unit/env-file.test.ts). A line outside the contract is reported by number and rule,
// never by content, so a secret cannot reach an error message.
//
//   blank line, or a comment: a line whose first non-space character is #
//   NAME=VALUE     NAME is letters, digits and _ (not starting with a digit), written from the first column, with no space before the =
//   VALUE          after the first =, up to the end of the line (a second = belongs to the value). It is either
//                    - empty;
//                    - unquoted: no leading or trailing space, no quote character, no $, no " #" (Compose starts a comment there);
//                    - wrapped in ONE pair of single quotes, or of double quotes, with the same quote not inside; double quotes also
//                      forbid \ and $ (Compose interprets them); use single quotes for a value that needs $ or \ literally.
//   The same name twice: the last one wins (Compose does the same). A leading byte-order mark and CRLF line ends are accepted.
//   NOT accepted (Compose would read them, but the other readers would not): `export NAME=...`, spaces around =, indented lines,
//   an inline comment, text after a closing quote, an unterminated quote, $ in an unquoted or double-quoted value.
export function parseEnvText(text) {
  const values = {};
  const problems = [];
  text.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/).forEach((line, index) => {
    const at = `line ${index + 1}`;
    if (line.trim() === "" || /^\s*#/.test(line)) return;
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!match) {
      let why = "is not a comment, a blank line or NAME=value";
      if (/^\s+\S/.test(line)) why = "starts with a space: write NAME=value from the first column";
      else if (/^export\s/.test(line)) why = "starts with `export`: write NAME=value";
      else if (/^[A-Za-z_][A-Za-z0-9_]*\s+=/.test(line)) why = "has a space before the =: write NAME=value";
      problems.push(`${at} ${why}`);
      return;
    }
    const [, name, raw] = match;
    const quote = raw[0];
    if (quote === '"' || quote === "'") {
      const inner = raw.slice(1, -1);
      if (raw.length < 2 || raw[raw.length - 1] !== quote) problems.push(`${at} (${name}): the quote is not closed, or text follows the closing quote (put the whole value in one pair of quotes, with no comment after it)`);
      else if (inner.includes(quote)) problems.push(`${at} (${name}): the same quote character appears inside the quotes`);
      else if (quote === '"' && /[\\$]/.test(inner)) problems.push(`${at} (${name}): a backslash or $ inside double quotes is interpreted by Docker Compose: use single quotes`);
      else values[name] = inner;
      return;
    }
    if (/^\s/.test(raw)) problems.push(`${at} (${name}): the value starts with a space`);
    else if (/\s$/.test(raw)) problems.push(`${at} (${name}): the value ends with a space`);
    else if (/["']/.test(raw)) problems.push(`${at} (${name}): a quote character is inside the value but does not wrap all of it`);
    else if (raw.includes("$")) problems.push(`${at} (${name}): the value contains $, which Docker Compose treats as a variable: wrap the value in single quotes`);
    else if (/\s#/.test(raw)) problems.push(`${at} (${name}): the value contains " #", which Docker Compose treats as a comment: remove it or quote the value`);
    else values[name] = raw;
  });
  return { values, problems };
}
