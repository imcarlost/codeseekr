import { test } from "node:test";
import assert from "node:assert/strict";
import { chunkFile } from "../src/chunking/chunker.js";

// The structural pass shares one AST walk with chunking: every named def must
// yield a symbol row (even nested inside an emitted chunk), and every call site
// an edge with its enclosing caller. These fixtures also pin the grammar node
// names per language — if a shipped grammar renames a def/call node, extraction
// fails soft (no rows), and these assertions catch the drift.

const OPTS = { maxChars: 1800, minChars: 8 };

const chunk = (name: string, source: string) => chunkFile(`/repo/${name}`, name, source, OPTS);

test("typescript: nested method inside a small emitted class still yields symbol rows", async () => {
  const src = `class AuthService {
  private embedder = { embed: (t: string) => t };

  async verifyJwt(token: string): Promise<boolean> {
    const decoded = this.embedder.embed(token);
    return decoded.length > 0;
  }
}
`;
  const { chunks, symbols, callEdges } = await chunk("auth.ts", src);
  // The class is small enough to emit whole — the old visit stopped there.
  assert.ok(chunks.some((c) => c.symbol === "AuthService"), "class chunk emitted");
  assert.ok(!chunks.some((c) => c.symbol === "AuthService.verifyJwt"), "no duplicate nested chunk");
  const method = symbols.find((s) => s.namePath === "AuthService.verifyJwt");
  assert.ok(method, "nested method must get a symbol row despite the emitted class chunk");
  assert.equal(method.name, "verifyJwt");
  assert.ok(method.signature && method.signature.includes("verifyJwt"), "signature captured");
  assert.ok(method.signature!.length <= 200, "signature capped");

  // Member-call chain resolves to its rightmost leaf, with the enclosing caller.
  const edge = callEdges.find((e) => e.calleeName === "embed");
  assert.ok(edge, "this.embedder.embed(...) must record an `embed` edge");
  assert.equal(edge.callerNamePath, "AuthService.verifyJwt");
});

test("typescript: top-level calls carry no callerNamePath; short names are dropped", async () => {
  const src = `import { setup } from "./setup.js";
setup();
q();
`;
  const { callEdges } = await chunk("main.ts", src);
  const edge = callEdges.find((e) => e.calleeName === "setup");
  assert.ok(edge, "top-level call recorded");
  assert.equal(edge.callerNamePath, undefined, "top level = no caller");
  assert.ok(!callEdges.some((e) => e.calleeName === "q"), "sub-2-char callee names are filtered");
});

test("python: decorated defs are unwrapped to their real name", async () => {
  const src = `import functools

@functools.cache
def fibonacci(n):
    if n < 2:
        return n
    return fibonacci(n - 1) + fibonacci(n - 2)
`;
  const { symbols, callEdges } = await chunk("fib.py", src);
  const sym = symbols.find((s) => s.name === "fibonacci");
  assert.ok(sym, "decorated_definition must unwrap to the inner function name");
  assert.ok(
    callEdges.some((e) => e.calleeName === "fibonacci" && e.callerNamePath === "fibonacci"),
    "recursive call edge inside the decorated def",
  );
});

test("go: type declarations are unwrapped to their type_spec name; calls recorded", async () => {
  const src = `package main

type Config struct {
	Name string
}

func load() Config {
	cfg := parseFile("config.json")
	return cfg
}
`;
  const { symbols, callEdges } = await chunk("main.go", src);
  assert.ok(symbols.some((s) => s.name === "Config"), "type_declaration unwraps to Config");
  assert.ok(symbols.some((s) => s.name === "load"), "function symbol");
  assert.ok(
    callEdges.some((e) => e.calleeName === "parseFile" && e.callerNamePath === "load"),
    "call_expression edge with enclosing func",
  );
});

test("rust: macro invocations and calls both produce edges", async () => {
  const src = `fn greet(name: &str) -> String {
    let upper = name.to_uppercase();
    println!("{}", upper);
    upper
}
`;
  const { symbols, callEdges } = await chunk("lib.rs", src);
  assert.ok(symbols.some((s) => s.name === "greet"));
  assert.ok(callEdges.some((e) => e.calleeName === "to_uppercase"), "method call edge");
  assert.ok(callEdges.some((e) => e.calleeName === "println"), "macro_invocation edge");
});

test("java: method invocations and constructor calls produce edges", async () => {
  const src = `class Greeter {
    String greet(String name) {
        StringBuilder sb = new StringBuilder();
        sb.append(name);
        return sb.toString();
    }
}
`;
  const { symbols, callEdges } = await chunk("Greeter.java", src);
  assert.ok(symbols.some((s) => s.namePath === "Greeter.greet"));
  assert.ok(callEdges.some((e) => e.calleeName === "append" && e.callerNamePath === "Greeter.greet"));
  assert.ok(callEdges.some((e) => e.calleeName === "StringBuilder"), "object_creation edge");
});

test("kotlin: fieldless grammar falls back to bare identifier children", async () => {
  const src = `class PINKeyboardCV(context: Context) {
    private val keys = mutableListOf<Int>()

    fun setUpKeys(view: View) {
        val btn = view.findViewById(R.id.key)
        keys.add(btn.id)
        render()
    }
}

object Session {
    fun ping() = pong()
}

fun topLevel(x: Int) = process(x)
`;
  const { symbols, callEdges } = await chunk("Pin.kt", src);
  // The fwcd grammar exposes NO fields; names come from bare identifier children.
  assert.ok(symbols.some((s) => s.name === "PINKeyboardCV" && s.kind === "class_declaration"), "class named via type_identifier");
  assert.ok(symbols.some((s) => s.namePath === "PINKeyboardCV.setUpKeys"), "method named via simple_identifier, nested path");
  assert.ok(symbols.some((s) => s.name === "Session" && s.kind === "object_declaration"), "object declaration named");
  assert.ok(symbols.some((s) => s.namePath === "Session.ping"));
  assert.ok(symbols.some((s) => s.name === "topLevel"));

  // Callee leaves via navigation_expression suffix descent.
  assert.ok(
    callEdges.some((e) => e.calleeName === "findViewById" && e.callerNamePath === "PINKeyboardCV.setUpKeys"),
    "member call resolves to its rightmost identifier",
  );
  assert.ok(callEdges.some((e) => e.calleeName === "add" && e.callerNamePath === "PINKeyboardCV.setUpKeys"), "this-style member call");
  assert.ok(callEdges.some((e) => e.calleeName === "render"), "bare call");
  assert.ok(callEdges.some((e) => e.calleeName === "pong" && e.callerNamePath === "Session.ping"));
  assert.ok(callEdges.some((e) => e.calleeName === "process" && e.callerNamePath === "topLevel"));
});

test("kotlin: scope functions never produce call edges (stoplist)", async () => {
  const src = `class PinViewModel(private val repo: PinRepo) {
    fun load() {
        val state = PinState().apply {
            attempts = repo.readAttempts()
        }
        state.let { publish(it) }
        run { warmUp() }
        also { trace(it) }
        with(state) { validate() }
    }
}
`;
  const { callEdges } = await chunk("PinViewModel.kt", src);
  for (const banned of ["apply", "let", "run", "also", "with"]) {
    assert.ok(
      !callEdges.some((e) => e.calleeName === banned),
      `scope function \`${banned}\` must not become a call edge`,
    );
  }
  // Real calls inside the scoped blocks still produce edges.
  assert.ok(callEdges.some((e) => e.calleeName === "readAttempts"), "call inside apply block kept");
  assert.ok(callEdges.some((e) => e.calleeName === "publish"), "call inside let block kept");
  assert.ok(callEdges.some((e) => e.calleeName === "warmUp"), "call inside run block kept");
  assert.ok(callEdges.some((e) => e.calleeName === "validate"), "call inside with block kept");
});

test("ruby: `call` nodes produce edges and methods get symbols", async () => {
  const src = `class Greeter
  def greet(name)
    puts format_name(name)
  end
end
`;
  const { symbols, callEdges } = await chunk("greeter.rb", src);
  assert.ok(symbols.some((s) => s.namePath === "Greeter.greet"));
  assert.ok(callEdges.some((e) => e.calleeName === "format_name"));
});

test("c: function definitions and call_expression edges", async () => {
  const src = `#include <stdio.h>

int add(int a, int b) {
    return a + b;
}

int main(void) {
    printf("%d\\n", add(1, 2));
    return 0;
}
`;
  const { symbols, callEdges } = await chunk("main.c", src);
  assert.ok(symbols.some((s) => s.name === "add"));
  assert.ok(callEdges.some((e) => e.calleeName === "add" && e.callerNamePath === "main"));
  assert.ok(callEdges.some((e) => e.calleeName === "printf"));
});

test("plaintext and unsupported files yield no structure, only line chunks", async () => {
  const { chunks, symbols, callEdges } = await chunk("notes.txt", "just some plain notes\nwith two lines\n");
  assert.ok(chunks.length > 0, "line chunks still emitted");
  assert.equal(symbols.length, 0);
  assert.equal(callEdges.length, 0);
});

test("gap chunks (top-level statements) produce no symbols", async () => {
  const src = `const LIMIT = 42;
const NAME = "codeseekr";

export function useLimit(): number {
  return LIMIT;
}
`;
  const { chunks, symbols } = await chunk("consts.ts", src);
  assert.ok(chunks.some((c) => c.kind === "block"), "gap chunk for the top-level consts");
  assert.deepEqual(
    symbols.map((s) => s.name),
    ["useLimit"],
    "only the function is a symbol; gap content is not",
  );
});

test("oversized def: its own lines become chunks carrying the def's symbol", async () => {
  // `outer` exceeds maxChars so it cannot be emitted whole; its body lines
  // around the nested `inner` def must still be chunked WITH symbol "outer",
  // not dropped into symbol-less gap chunks.
  const src = `def outer():
    x = 1
    y = 2
    def inner():
        return x + y
    z = inner()
    return z
`;
  const { chunks, symbols } = await chunkFile("/repo/big.py", "big.py", src, { maxChars: 60, minChars: 8 });
  const outerSpan = symbols.find((s) => s.namePath === "outer");
  assert.ok(outerSpan, "outer symbol row exists");
  assert.ok(chunks.some((c) => c.symbol === "outer"), "overflow chunks carry the outer def's symbol");
  assert.ok(chunks.some((c) => c.symbol === "outer.inner"), "nested def still emitted with its own symbol");
  const overlapping = chunks.filter(
    (c) => !c.symbol && c.startLine >= outerSpan.startLine && c.endLine <= outerSpan.endLine,
  );
  assert.deepEqual(overlapping, [], "no symbol-less chunks inside the oversized def's span");
});

test("doc comments attach to the def they precede; detached comments stay gap chunks", async () => {
  const src = `package main

// Config holds the runtime configuration for the app.
type Config struct {
	Name string
}

// Free-standing note, not a doc comment.

func load() Config {
	return Config{}
}
`;
  const { chunks } = await chunk("main.go", src);
  const config = chunks.find((c) => c.symbol === "Config");
  assert.ok(config, "Config chunk exists");
  assert.ok(
    config.content.startsWith("// Config holds the runtime configuration"),
    "doc comment leads the def chunk",
  );
  assert.equal(config.startLine, 3, "chunk span covers the comment");
  const strayComment = chunks.filter((c) => !c.symbol && c.content.includes("Free-standing note"));
  assert.equal(strayComment.length, 1, "comment separated by a blank line remains a gap chunk");
  const dupComment = chunks.filter((c) => !c.symbol && c.content.includes("Config holds"));
  assert.deepEqual(dupComment, [], "attached comment is not re-emitted as a gap chunk");
});

// `export const f = async () => {}` is the dominant definition style in modern
// TypeScript, and the arrow carries no name of its own — the binder does. Before
// this was handled, one real service indexed 4 arrow functions against 345 in
// source, and 99% of its call edges had no caller attribution, so the call graph
// had almost no upstream to walk. These assertions pin both halves: the borrowed
// name, and the callers it makes attributable.
test("typescript: a function expression borrows the name of whatever binds it", async () => {
  const src = `export const selectAndUpload = async (): Promise<void> => { await helper(1); };
const helper = (a: number) => a + 1;
class C { prop = () => 3; }
const bag = { method: () => 1 };
`;
  const { symbols, callEdges } = await chunk("bind.ts", src);
  const named = symbols.filter((s) => s.kind === "arrow_function").map((s) => s.name).sort();
  assert.deepEqual(named, ["helper", "method", "prop", "selectAndUpload"]);
  // The point of the name: the call inside now has a caller to hang off.
  const edge = callEdges.find((e) => e.calleeName === "helper");
  assert.equal(edge?.callerNamePath, "selectAndUpload");
});

test("typescript: an unbound function expression stays anonymous", async () => {
  const src = `export default () => 2;
const run = () => { [1, 2].map((x) => x * 2); };
function outer(cb = () => 0) { return cb(); }
`;
  const { symbols } = await chunk("anon.ts", src);
  // Only `run` is bound to a name. The default export, the .map callback and the
  // default parameter each have no binder — naming them would invent an
  // identifier that resolveCallee's repo-unique rule could bind real calls to.
  assert.deepEqual(symbols.filter((s) => s.kind === "arrow_function").map((s) => s.name), ["run"]);
});

// Swift's `property_declaration` covers a local `let` inside a method just as
// much as a stored property on a type. Indexed as a symbol, that one-line local
// out-scopes the method and becomes the recorded caller for every call in its
// initializer. On iOS-mach that was 33,900 edges, 20.5% of all attributed ones,
// where getCallersOf handed traversal a local variable instead of the function
// that actually calls. `localInside` makes function-local bindings transparent.
//
// These are the first Swift cases in the suite: the grammar is one of the
// multi-MB wasm modules that OOM V8's Turboshaft tier-up, so `npm test` runs
// under --liftoff-only (same reason bootstrap.ts re-execs). Without that flag
// the assertions still pass and the process then dies.
test("swift: a local binding does not out-scope the function that contains it", async () => {
  const src = `class CodableHelper {
    func decode(_ d: Data) -> T? {
        let decoder = JSONDecoder()
        return try? decoder.decode(T.self, from: d)
    }
}
`;
  const { symbols, callEdges } = await chunk("CodableHelper.swift", src);
  assert.equal(symbols.some((s) => s.namePath === "CodableHelper.decode.decoder"), false);
  assert.equal(callEdges.find((e) => e.calleeName === "JSONDecoder")?.callerNamePath, "CodableHelper.decode");
});

test("swift: member and top-level properties keep their symbols and edges", async () => {
  const src = `class Holder {
    let shared = makeShared()
    var computed: Int { computeIt() }
}
let topLevel: () -> Void = { doThing() }
`;
  const { symbols, callEdges } = await chunk("Holder.swift", src);
  const props = symbols.filter((s) => s.kind === "property_declaration").map((s) => s.namePath).sort();
  assert.deepEqual(props, ["Holder.computed", "Holder.shared", "topLevel"]);
  const caller = (callee: string) => callEdges.find((e) => e.calleeName === callee)?.callerNamePath;
  assert.equal(caller("makeShared"), "Holder.shared");
  assert.equal(caller("computeIt"), "Holder.computed");
  assert.equal(caller("doThing"), "topLevel");
});
