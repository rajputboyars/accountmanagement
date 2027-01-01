import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parseEnvText } from "../../scripts/lib/env-file.mjs";

/**
 * Review finding L-2: scripts/client-preflight.mjs, scripts/deploy.sh and `docker compose --env-file` each read deploy/.env by their
 * own rules (spaces around =, inline comments, quotes, $ and `export` were read differently). Now one parser with a small contract
 * (scripts/lib/env-file.mjs) serves the first two, and a test below compares it with Docker Compose itself. Synthetic values only.
 */
const SECRET = "Sup3r-Secret-Value-DoNotPrint-123";
const parse = (text: string) => parseEnvText(text) as { values: Record<string, string>; problems: string[] };
const dir = mkdtempSync(join(tmpdir(), "envfile-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("env file contract: accepted forms", () => {
  it.each([
    ["plain", "A=1", "1"],
    ["empty value", "A=", ""],
    ["equals signs inside the value", "A=abc==", "abc=="],
    ["a second = in the value", "A=x=y=z", "x=y=z"],
    ["# without a space before it belongs to the value", "A=x#y", "x#y"],
    ["spaces inside an unquoted value", "A=a b c", "a b c"],
    ["a backslash unquoted is literal", "A=ab\\cd", "ab\\cd"],
    ["double quotes are removed", 'A="five"', "five"],
    ["single quotes are removed", "A='six'", "six"],
    ["an apostrophe inside double quotes", `A="it's"`, "it's"],
    ["double quotes inside single quotes", `A='say "hi"'`, 'say "hi"'],
    ["$ is literal inside single quotes", "A='pa$$word'", "pa$$word"],
    ["a quoted value keeps its inner spaces", `A=" spaced "`, " spaced "],
    ["empty quotes", 'A=""', ""],
    ["a name with digits and underscores", "_A1_b=ok", "ok"],
  ])("%s", (_label, line, expected) => {
    const result = parse(line);
    expect(result.problems).toEqual([]);
    expect(Object.values(result.values)[0]).toBe(expected);
  });

  it("comments, blank lines, indented comments, CRLF line ends and a byte-order mark are accepted; the last duplicate wins", () => {
    const result = parse("\uFEFF# top\r\n\r\n   # indented comment\r\nA=1\r\nB=2\r\nA=3\r\n");
    expect(result.problems).toEqual([]);
    expect(result.values).toEqual({ A: "3", B: "2" });
  });

  it("every shipped example file fits the contract (no valid existing configuration is rejected)", () => {
    for (const name of readdirSync("deploy").filter((file) => /^env\..*\.example$/.test(file))) {
      expect(parse(readFileSync(join("deploy", name), "utf8")).problems, name).toEqual([]);
    }
  });
});

describe("env file contract: malformed entries are reported by line and rule, never by content", () => {
  it.each([
    ["spaces around =", `A = ${SECRET}`, /line 2 has a space before the =/],
    ["a space before =", `A =${SECRET}`, /line 2 has a space before the =/],
    ["an indented assignment", `  A=${SECRET}`, /line 2 starts with a space/],
    ["export", `export A=${SECRET}`, /line 2 starts with `export`/],
    ["no =", SECRET, /line 2 is not a comment, a blank line or NAME=value/],
    ["a name starting with a digit", `1A=${SECRET}`, /line 2 is not a comment/],
    ["a name with a hyphen", `A-B=${SECRET}`, /line 2 is not a comment/],
    ["an inline comment", `A=${SECRET} # note`, /\(A\): the value contains " #"/],
    ["a trailing space", `A=${SECRET} `, /\(A\): the value ends with a space/],
    ["a leading space in the value", `A= ${SECRET}`, /\(A\): the value starts with a space/],
    ["an unterminated double quote", `A="${SECRET}`, /\(A\): the quote is not closed/],
    ["an unterminated single quote", `A='${SECRET}`, /\(A\): the quote is not closed/],
    ["text after the closing quote", `A="${SECRET}" extra`, /\(A\): the quote is not closed, or text follows/],
    ["a comment after a quoted value", `A='${SECRET}' # note`, /\(A\): the quote is not closed, or text follows/],
    ["the same quote inside the quotes", `A='${SECRET}'x'`, /\(A\): the same quote character appears inside/],
    ["a quote in the middle of an unquoted value", `A=${SECRET}"x"`, /\(A\): a quote character is inside the value/],
    ["$ unquoted", `A=${SECRET}$HOME`, /\(A\): the value contains \$/],
    ["$ in double quotes", `A="${SECRET}$HOME"`, /\(A\): a backslash or \$ inside double quotes/],
    ["a backslash in double quotes", `A="${SECRET}\\n"`, /\(A\): a backslash or \$ inside double quotes/],
  ])("%s", (_label, line, rule) => {
    const result = parse(`OK=fine\n${line}\n`);
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]).toMatch(/^line 2/);
    expect(result.problems[0]).toMatch(rule);
    expect(JSON.stringify(result)).not.toContain(SECRET); // neither the problems nor the values hold the line's content
    expect(result.values).toEqual({ OK: "fine" }); // the good line is still read; the bad one is not
  });
  it("a missing variable is simply absent", () => {
    expect(parse("A=1").values.B).toBeUndefined();
  });
});

describe("scripts/lib/env-get.mjs (what deploy.sh uses)", () => {
  const get = (text: string, what: string) => {
    const file = join(dir, `${Math.random().toString(36).slice(2)}.env`);
    writeFileSync(file, text);
    const result = spawnSync(process.execPath, ["scripts/lib/env-get.mjs", file, what], { encoding: "utf8" });
    return { code: result.status, out: result.stdout, err: result.stderr };
  };
  it("prints a value exactly, and nothing for a missing or empty one", () => {
    expect(get(`A="quoted"\nB=${SECRET}\nC=\n`, "A").out).toBe("quoted");
    expect(get(`B=${SECRET}\n`, "B").out).toBe(SECRET);
    expect(get("B=1\n", "MISSING")).toMatchObject({ code: 0, out: "" });
    expect(get("C=\n", "C")).toMatchObject({ code: 0, out: "" });
  });
  it("--check accepts a good file and refuses a malformed one with line numbers only", () => {
    expect(get("A=1\n", "--check").code).toBe(0);
    const bad = get(`A = ${SECRET}\nB=${SECRET} # c\n`, "--check");
    expect(bad.code).toBe(1);
    expect(bad.err).toMatch(/line 1 has a space before the =/);
    expect(bad.err).toMatch(/line 2 \(B\)/);
    expect(bad.out + bad.err).not.toContain(SECRET);
  });
  it("a malformed file yields no value at all, and an unreadable file exits 2", () => {
    expect(get(`A=1\nB = ${SECRET}\n`, "A")).toMatchObject({ code: 1, out: "" });
    expect(spawnSync(process.execPath, ["scripts/lib/env-get.mjs", join(dir, "absent.env"), "A"], { encoding: "utf8" }).status).toBe(2);
    expect(spawnSync(process.execPath, ["scripts/lib/env-get.mjs"], { encoding: "utf8" }).status).toBe(2);
  });
});

// The reference reader. Skipped where Docker Compose is not installed (it is on the CI runner and on a client's server).
const compose = spawnSync("docker", ["compose", "version"], { encoding: "utf8" });
describe.skipIf(compose.status !== 0)("the parser agrees with Docker Compose on every accepted form", () => {
  it("gives Compose and the parser the same value for each accepted line", () => {
    const cases: [string, string][] = [
      ["V0", "x"], ["V1", ""], ["V2", "abc=="], ["V3", "x=y=z"], ["V4", "x#y"], ["V5", "a b c"], ["V6", "ab\\cd"], ["V7", '"five"'],
      ["V8", "'six'"], ["V9", `"it's"`], ["V10", `'say "hi"'`], ["V11", "'pa$$word'"], ["V12", '" spaced "'], ["V13", '""'], ["V14", "1.1"],
    ];
    const names = cases.map(([name]) => name);
    writeFileSync(join(dir, "compose.yml"), `services:\n  x:\n    image: busybox\n    environment:\n${names.map((n) => `      ${n}: "\${${n}-UNSET}"`).join("\n")}\n`);
    const text = `# comment\r\n${cases.map(([name, value]) => `${name}=${value}`).join("\r\n")}\r\n`;
    writeFileSync(join(dir, "c.env"), text);
    const mine = parse(text);
    expect(mine.problems).toEqual([]);
    const result = spawnSync("docker", ["compose", "-f", join(dir, "compose.yml"), "--env-file", join(dir, "c.env"), "config", "--format", "json"], { encoding: "utf8", env: { ...process.env, MSYS_NO_PATHCONV: "1" } });
    expect(result.status, result.stderr).toBe(0);
    const theirs = JSON.parse(result.stdout).services.x.environment as Record<string, string>;
    for (const name of names) expect(theirs[name].replace(/\$\$/g, "$"), name).toBe(mine.values[name]);
  }, 60_000);
});
