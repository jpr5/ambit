import { describe, expect, test } from "bun:test";
import { parseCsv, readTable } from "../src";

describe("parseCsv", () => {
  test("quoted fields keep commas, doubled quotes and line breaks", () => {
    expect(parseCsv('a,"b, c","say ""hi""","two\nlines"\n')).toEqual([
      ["a", "b, c", 'say "hi"', "two\nlines"],
    ]);
  });

  test("CRLF, LF and CR all end a row, and a byte-order mark is dropped", () => {
    expect(parseCsv("\uFEFFa,b\r\nc,d\re,f\ng,h")).toEqual([
      ["a", "b"],
      ["c", "d"],
      ["e", "f"],
      ["g", "h"],
    ]);
  });

  test("a line break inside a field is \\n, whichever system wrote the file", () => {
    expect(parseCsv('a,"one\r\ntwo"\r\nb,"three\rfour"\r\n')).toEqual([
      ["a", "one\ntwo"],
      ["b", "three\nfour"],
    ]);
  });

  test("empty fields are kept in place", () => {
    expect(parseCsv("a,,c\n,,\n")).toEqual([
      ["a", "", "c"],
      ["", "", ""],
    ]);
  });
});

describe("readTable", () => {
  test("starts at the header row, skipping a note above it, and numbers rows as a spreadsheet does", () => {
    const table = readTable(
      'Notes:\n"something"\n\nName,Email\nSam,sam@example.org\n\n',
      "Email",
    );
    expect(table?.headers).toEqual(["Name", "Email"]);
    expect(table?.rows).toEqual([
      {
        row: 5,
        values: new Map([
          ["Name", "Sam"],
          ["Email", "sam@example.org"],
        ]),
      },
    ]);
  });

  test("null when the header is not there", () => {
    expect(readTable("a,b\n1,2\n", "Email")).toBeNull();
  });
});
