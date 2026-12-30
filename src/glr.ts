import * as TSU from "@panyam/tsutils";
import * as TLEX from "tlex";
import { Sym, Grammar, Rule } from "./grammar";
import {
  PFNode,
  ParallelParser as ParserBase,
  BeforeAddingChildCallback,
  RuleReductionCallback,
  NextTokenCallback,
} from "./parser";
import { LRActionType, ParseTable } from "./lr";
import { ParseError } from "./errors";

type NumMap<T> = TSU.NumMap<T>;

/**
 * Shared packed parse forest
 */
export class SPPF {
  nodes: PFNode[] = [];
  // Stack edges point to one node per symbol and input span. Adding an alternative
  // to it also updates reductions that already use that edge.
  private spans = new Map<string, PFNode>();
  private alternatives = new Map<PFNode, PFNode[][]>();

  addNode(sym: Sym, value: any, ...children: PFNode[]): PFNode {
    const out = new PFNode(this.nodes.length, sym, value, ...children);
    this.nodes.push(out);
    return out;
  }

  reduce(sym: Sym, start: number, end: number, children: PFNode[]): PFNode {
    const key = `${sym.id}:${start}:${end}`;
    const existing = this.spans.get(key);
    if (!existing) {
      const node = this.addNode(sym, null, ...children);
      this.spans.set(key, node);
      return node;
    }

    const choices = this.alternatives.get(existing) || [existing.children];
    if (!choices.some((seq) => seq.length === children.length && seq.every((child, i) => child === children[i]))) {
      choices.push(children);
      this.alternatives.set(existing, choices);
    }
    return existing;
  }

  /** Expand only the accepted forest, reusing common subtrees across parses. */
  trees(root: PFNode): PFNode[] {
    if (!this.alternatives.size) return [root];
    const expanded = new Map<PFNode, PFNode[]>();
    const visiting = new Set<PFNode>();
    const expand = (node: PFNode): PFNode[] => {
      const known = expanded.get(node);
      if (known) return known;
      if (visiting.has(node)) {
        throw new ParseError("Cannot enumerate an infinitely ambiguous forest", "CyclicForest", { node });
      }
      visiting.add(node);
      const trees: PFNode[] = [];
      for (const children of this.alternatives.get(node) || [node.children]) {
        let sequences: PFNode[][] = [[]];
        for (const child of children) {
          const choices = expand(child);
          sequences = sequences.flatMap((prefix) => choices.map((choice) => [...prefix, choice]));
        }
        for (const seq of sequences) {
          // The first combination is the one the original node already holds.
          trees.push(trees.length === 0 ? node : this.addNode(node.sym, node.value, ...seq));
        }
      }
      visiting.delete(node);
      expanded.set(node, trees);
      return trees;
    };
    return expand(root);
  }
}

/*
 * A vertex in the graph structured stack.
 * Unlike the traditional vertex where a seperate vertex is used for state and symbols
 * we use the same to store both.
 *
 * A typical stack (or graph structured stack) looks like:
 *
 * S0 -> X1 -> S1 -> X2 -> S2 ....
 *   |
 *   |-> X4 -> S4 -> X5 -> S5
 *
 * Except for S0, every Sn must have a corresponding Xn before it and when
 * traversing these stacks (or graphs) we need one when accessing the other.
 * So combining the two in a single vertex object simplifies a lot of things.
 *
 * S0 can simply be encoded with a null X node.
 *
 * Another change is that instead of keeping a symbol in the vertex we keep a pointer
 * to the node on the shared packed forest to reuse common sub parse trees.
 */
export class GSSVertex {
  gen = 0;
  outgoing: NumMap<PFNode> = {};
  constructor(
    public readonly id: number,
    public readonly stateId: number,
  ) {}

  addEdge(another: GSSVertex, pfNode: PFNode): void {
    if (!this.hasOutgoing(another)) {
      this.outgoing[another.id] = pfNode;
    }
  }

  hasOutgoing(another: GSSVertex): boolean {
    return another.id in this.outgoing;
  }
}

export class GSS {
  gen = 0;
  protected vertices: GSSVertex[] = [];
  addVertex(stateId: number): GSSVertex {
    const out = new GSSVertex(this.vertices.length, stateId);
    out.gen = this.gen;
    this.vertices.push(out);
    return out;
  }

  getVertex(id: number): GSSVertex {
    return this.vertices[id];
  }

  recurse(startV: GSSVertex, length: number, path: GSSVertex[], callback: () => void): void {
    path[length] = startV;
    if (length === 0) {
      callback();
      return;
    }
    for (const anotherId in startV.outgoing) {
      this.recurse(this.vertices[anotherId], length - 1, path, callback);
    }
  }
}

export class Parser extends ParserBase {
  /**
   * Whether to flatten parse tree nodes with a single child.
   */
  flatten: boolean;
  beforeAddingChildNode: BeforeAddingChildCallback;
  onReduction: RuleReductionCallback;
  onNextToken: NextTokenCallback;

  /**
   * Parses the input and returns the resulting root Parse Tree node.
   */
  gss: GSS;
  sppf: SPPF;
  rootVertex: null | GSSVertex;
  A: GSSVertex[];
  U: GSSVertex[];
  Unext: GSSVertex[];
  R: [GSSVertex, Rule, GSSVertex[]][];
  Q: [GSSVertex, number][];

  constructor(
    public readonly parseTable: ParseTable,
    config: any = {},
  ) {
    super();
    this.flatten = config.flatten || false;
    this.beforeAddingChildNode = config.beforeAddingChildNode;
    this.onReduction = config.onReduction;
    this.onNextToken = config.onNextToken;
  }

  get grammar(): Grammar {
    return this.parseTable.grammar;
  }

  protected parseInput(input: TLEX.Tape, delegate: any = null): PFNode[] {
    this.reset();
    while (true) {
      const token = this.tokenbuffer.peek(input);
      if (token == null) break;
      const next = this.onNextToken ? this.onNextToken(token) : token;
      if (next != null) this.processToken(next);
      this.tokenbuffer.next(input);
    }

    // The augmented start rule accepts at EOF, after the last reductions.
    this.processToken(null);
    const root = this.rootVertex?.outgoing[0];
    if (!root) this.unexpected(null, this.grammar.Eof);
    return this.sppf.trees(root);
  }

  reset(): void {
    this.gss = new GSS();
    this.sppf = new SPPF();
    this.rootVertex = null;
    this.U = [this.gss.addVertex(0)];
    this.A = [];
    this.Unext = [];
    this.R = [];
    this.Q = [];
  }

  private unexpected(token: TLEX.Token | null, nextSym: Sym): never {
    throw new ParseError(`Unexpected Token: '${nextSym.label}'`, "UnexpectedToken", {
      state: this.U[0].stateId,
      token,
      nextSym,
    });
  }

  processToken(token: TLEX.Token | null): void {
    const nextSym = token == null ? this.grammar.Eof : this.getSym(token);
    // U is the entire current frontier; only A is drained by the actor.
    this.A = [...this.U];
    while (this.A.length || this.R.length) {
      if (this.A.length) this.processAction(token);
      else this.processReductions(nextSym);
    }
    if (token == null) return;
    if (!this.Q.length) this.unexpected(token, nextSym);
    this.processShifts(nextSym, token.value, token);
    this.U = this.Unext;
  }

  processShifts(nextSym: Sym, nextValue: any, token: TLEX.Token | null = null): void {
    this.gss.gen++;
    this.Unext = [];
    const terminal = this.sppf.addNode(nextSym, nextValue);
    terminal.token = token;
    while (this.Q.length) {
      const [v, state] = this.Q.pop()!;
      let u = this.Unext.find((vertex) => vertex.stateId === state);
      if (!u) {
        u = this.gss.addVertex(state);
        this.Unext.push(u);
      }
      u.addEdge(v, terminal);
    }
  }

  processReductions(nextSym: Sym): void {
    const [w, rule, path] = this.R.pop()!;
    const state = this.parseTable.getActions(w.stateId, rule.nt)[0]?.gotoState;
    if (state == null) return;

    // A reduction of length n follows n edges back to w, including zero for epsilon.
    const children = path.slice(1).map((vertex, i) => vertex.outgoing[path[i].id]);
    const node = this.sppf.reduce(rule.nt, w.gen, this.gss.gen, children);
    let u = this.U.find((vertex) => vertex.stateId === state);
    if (!u) {
      u = this.gss.addVertex(state);
      this.U.push(u);
      this.A.push(u);
      u.addEdge(w, node);
      return;
    }
    if (u.hasOutgoing(w)) return;
    u.addEdge(w, node);

    // A new edge may complete more paths for reductions already considered.
    // Pending actors will see it when they run. Shifts do not need replaying.
    for (const v of this.U) {
      if (this.A.includes(v)) continue;
      for (const action of this.parseTable.getActions(v.stateId, nextSym)) {
        if (action.tag === LRActionType.REDUCE) this.queueReduction(v, action.rule!, [u, w]);
      }
    }
  }

  private queueReduction(v: GSSVertex, rule: Rule, via?: [GSSVertex, GSSVertex]): void {
    const path: GSSVertex[] = [];
    this.gss.recurse(v, rule.rhs.length, path, () => {
      if (via && !path.some((vertex, i) => vertex === via[0] && path[i - 1] === via[1])) return;
      this.R.push([path[0], rule, [...path]]);
    });
  }

  processAction(token: TLEX.Token | null): void {
    const v = this.A.pop();
    if (!v) return;
    const nextSym = token == null ? this.grammar.Eof : this.getSym(token);
    for (const action of this.parseTable.getActions(v.stateId, nextSym)) {
      if (action.tag === LRActionType.ACCEPT) {
        this.rootVertex = v;
      } else if (action.tag === LRActionType.SHIFT) {
        TSU.assert(action.gotoState != null, "gotoState cannot be null for shifts");
        this.Q.push([v, action.gotoState]);
      } else if (action.tag === LRActionType.REDUCE) {
        TSU.assert(action.rule != null, "Rule cannot be null for reduce actions");
        this.queueReduction(v, action.rule);
      }
    }
  }
}
