import {
  parseDiagram,
  serializeDiagram,
  detectType,
  shiftPathD,
} from "../.gate/engine.mjs";

console.log("detect state:", detectType("stateDiagram-v2\n[*] --> A"));

const fc = `flowchart LR
    subgraph one [Group One]
      direction TB
      a[Start] -->|go| b(Round)
    end
    c[End]
    a & b --> c
    a -.-> b
    b == heavy ==> c
    x ~~~ y
    classDef bold fill:#f9f,stroke:#333
    class a bold
    style c fill:#eee`;
const p = parseDiagram(fc);
const t1 = serializeDiagram(p.doc);
console.log("--- fc t1 ---");
console.log(t1);
const t2 = serializeDiagram(parseDiagram(t1).doc);
console.log("--- fc t2 ---");
console.log(t2);
console.log("fc stable:", t1 === t2);

const seq = `sequenceDiagram
    autonumber
    participant A as Alice
    actor B as Bob
    A->>B: Hello
    loop every day
      B-->>A: Ping
    end
    Note over A,B: Chatting
    B-x A: Bye`;
const s = parseDiagram(seq);
console.log(
  "--- seq kinds ---",
  s.doc.model.items.map((i) => ("arrow" in i ? "msg" : "of" in i ? "note" : "raw")),
);

const st = parseDiagram(`stateDiagram-v2
    [*] --> Idle
    state "Running fast" as R
    Idle --> R : start
    state Active {
      [*] --> A1
    }
    R --> [*]`);
console.log("--- state rels ---", JSON.stringify(st.doc.model.rels));
console.log("--- state entities ---", JSON.stringify(st.doc.model.entities));

const er = parseDiagram("erDiagram\n    CUSTOMER ||--o{ ORDER : places");
console.log("--- er rels ---", JSON.stringify(er.doc.model.rels));

const mm = parseDiagram(`mindmap
  root((mind))
    ::icon(fa fa-book)
    Origins
      "[Square kid]"
    Tasks
      Write`);
console.log("--- mm root ---", JSON.stringify(mm.doc.model.root, null, 1));

console.log(
  "--- shift ---",
  JSON.stringify(
    shiftPathD("M 10 20 C 10 40, 90 40, 90 20", {
      start: { x: 5, y: 5 },
      end: { x: -10, y: 0 },
    }),
  ),
);
