import mermaid from "mermaid";
import { compare, renderNormalized } from "../tests/render.mjs";
mermaid.initialize({ startOnLoad: false, securityLevel: "strict" });
const mid = `stateDiagram-v2
    [*] --> Idle
    classDef hot fill:#f00
    Idle --> Running : start
    class Idle hot
    Running --> Idle : stop
    style Running fill:#ff0000
    Running --> [*]
`;
const end = `stateDiagram-v2
    [*] --> Idle
    Idle --> Running : start
    Running --> Idle : stop
    Running --> [*]
    classDef hot fill:#f00
    class Idle hot
    style Running fill:#ff0000
`;
const top = `stateDiagram-v2
    classDef hot fill:#f00
    class Idle hot
    [*] --> Idle
    Idle --> Running : start
    Running --> Idle : stop
    Running --> [*]
    style Running fill:#ff0000
`;
const a = await renderNormalized("sp-a", mid);
const a2 = await renderNormalized("sp-a2", mid);
const b = await renderNormalized("sp-b", end);
const c = await renderNormalized("sp-c", top);
console.log("two stock renders of the middle form:", compare(a.svg, a2.svg, a2.svg));
console.log("middle vs end:", compare(a.svg, a2.svg, b.svg));
console.log("middle vs top:", compare(a.svg, a2.svg, c.svg));
