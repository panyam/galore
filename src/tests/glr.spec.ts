/**
 * @jest-environment jsdom
 */
import { ParseError } from "../errors";
import { newLRParser, newParseTable } from "../factory";
import { Parser } from "../glr";
import { PFNode } from "../parser";

function parserFor(grammar: string): Parser {
  const [table, tokenizer] = newParseTable(grammar, { type: "slr" });
  return new Parser(table).setTokenizer(tokenizer!);
}

describe("GLR parsing", () => {
  const ambiguous = `
    %token id /[a-z]+/
    %token plus "+"
    %skip /[ ]+/
    E -> E plus E | id ;
  `;

  test("both associations of a shift/reduce conflict survive a shared stack edge", () => {
    const [lr] = newLRParser(ambiguous, { type: "slr" });
    expect(() => lr.parse("a+b+c")).toThrow("Multiple actions");

    const roots = parserFor(ambiguous).parse("a + b + c");
    const shape = (node: PFNode): string =>
      node.childCount === 1 ? node.childAt(0).value : `(${shape(node.childAt(0))}+${shape(node.childAt(2))})`;
    expect(roots.map(shape).sort()).toEqual(["((a+b)+c)", "(a+(b+c))"]);
    for (const root of roots) {
      expect(root.sym.label).toBe("E");
      expect([root.start, root.end]).toEqual([0, 9]);
      expect(root.childAt(1).token?.value).toBe("+");
    }
    const [left, right] = roots.sort((a, b) => b.childAt(0).childCount - a.childAt(0).childCount);
    expect(left.childAt(0).childAt(0)).toBe(right.childAt(0));
  });

  test("independent ambiguous children produce every combination, once", () => {
    const parser = parserFor('S -> A A ; A -> B | C ; B -> "x" ; C -> "x" ;');
    const choices = parser.parse("xx").map((root) => root.children.map((child) => child.childAt(0).sym.label).join(""));
    expect(choices.sort()).toEqual(["BB", "BC", "CB", "CC"]);
  });

  test("nullable reductions include paths of length zero, even at EOF", () => {
    const parser = parserFor('S -> A A ; A -> "x" | ;');
    const [empty] = parser.parse("");
    expect(empty.debugValue()).toEqual(["S", [["A"], ["A"]]]);
    expect(empty.start).toBeNull();
    expect(empty.end).toBeNull();
    expect(
      parser
        .parse("x")
        .map((root) => root.childAt(0).childCount)
        .sort(),
    ).toEqual([0, 1]);
    expect(parser.parse("xx")).toHaveLength(1);
  });

  test("the parser can be reused after a bad lookahead or premature EOF", () => {
    const parser = parserFor(ambiguous);
    const expected = [["E", [["id", "a"]]]];
    expect(parser.parse("a").map((root) => root.debugValue())).toEqual(expected);
    expect(() => parser.parse("+")).toThrow(ParseError);
    expect(parser.parse("a").map((root) => root.debugValue())).toEqual(expected);
    expect(() => parser.parse("a+")).toThrow(ParseError);
    expect(parser.parse("a").map((root) => root.debugValue())).toEqual(expected);
  });

  test("a filtered token is consumed exactly once", () => {
    const parser = parserFor(ambiguous);
    const values: string[] = [];
    parser.onNextToken = (token) => {
      values.push(token.value);
      return token.value === "+" ? null : token;
    };
    expect(parser.parse("+a+")[0].childAt(0).value).toBe("a");
    expect(values).toEqual(["+", "a", "+"]);
  });

  test("a cyclic forest cannot be enumerated as a finite list of trees", () => {
    expect(() => parserFor('S -> S | "a" ;').parse("a")).toThrow(/infinitely ambiguous/);
  });
});
