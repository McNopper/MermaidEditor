import { parseDiagram, serializeDiagram, applyOp } from "../.gate/engine.mjs";
const REJECTED = {
  "no blanks around the colon": "timeline\n    2002:A\n    2003 : B\n",
  "empty event": "timeline\n    2002 :\n",
  "empty event piece": "timeline\n    2002 : A : : B\n",
  "section with a colon": "timeline\n    section S : T\n    2002 : A\n",
  "event without a period": "timeline\n    : B\n    2002 : A\n",
  "comment in a statement": "timeline\n    2002 : A %% note\n",
};
for (const [name, text] of Object.entries(REJECTED)) {
  const p1 = parseDiagram(text);
  const t1 = serializeDiagram(p1.doc);
  const p2 = parseDiagram(t1);
  console.log(name.padEnd(28), "degraded:", p1.doc.degraded, "| stable:", serializeDiagram(p2.doc) === t1, "| keeps:", JSON.stringify(text.split("\n")[1].trim()), "in:", JSON.stringify(t1));
}
console.log("\n--- ops");
const base = "timeline\n    title T\n    2000 : Start\n    section One\n        2002 : A\n";
const after = (...ops) => { let d = parseDiagram(base).doc; for (const op of ops) d = applyOp(d, op); return serializeDiagram(d); };
console.log("delete e2.1:", JSON.stringify(after({ op: "delete", key: "e2.1" })));
console.log("rename s1:", JSON.stringify(after({ op: "rename", key: "s1", label: "Phase" })));
console.log("rename p1:", JSON.stringify(after({ op: "rename", key: "p1", label: "2001" })));
console.log("addEvent p2:", JSON.stringify(after({ op: "addEvent", period: "p2", text: "Also" })));
