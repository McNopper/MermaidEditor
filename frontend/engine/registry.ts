// Diagram type registry: detection from the header keyword, the edit tier,
// and the New-diagram templates. Templates are smoke-rendered headlessly by
// the gate (tests/templates.test.mjs) so a keyword that mermaid rejects is
// caught at build time, not by the user.

import type { DiagramType, EditTier } from "./types";

export interface DiagramMeta {
  type: DiagramType;
  label: string;
  tier: EditTier;
  template: string | null;
}

const T = (s: string): string => s.replace(/^\n/, "");

export const DIAGRAM_TYPES: DiagramMeta[] = [
  {
    type: "flowchart",
    label: "Flowchart",
    tier: "visual",
    template: T(`flowchart TD
    A[Start] --> B{Decision}
    B -- Yes --> C[Do it]
    B -- No --> D[Stop]
    C --> D`),
  },
  {
    type: "sequence",
    label: "Sequence Diagram",
    tier: "visual",
    template: T(`sequenceDiagram
    autonumber
    participant U as User
    participant S as System
    U->>S: Request
    S-->>U: Response
    Note over U,S: Handled`),
  },
  {
    type: "class",
    label: "Class Diagram",
    tier: "visual",
    template: T(`classDiagram
    class Animal {
        +String name
        +makeSound()
    }
    class Dog
    Animal <|-- Dog`),
  },
  {
    type: "state",
    label: "State Diagram",
    tier: "visual",
    template: T(`stateDiagram-v2
    [*] --> Idle
    Idle --> Running : start
    Running --> Idle : stop
    Running --> [*]`),
  },
  {
    type: "er",
    label: "Entity Relationship Diagram",
    tier: "visual",
    template: T(`erDiagram
    CUSTOMER ||--o{ ORDER : places
    CUSTOMER {
        string name
        string email
    }
    ORDER {
        int number
        date created
    }`),
  },
  {
    type: "mindmap",
    label: "Mindmap",
    tier: "visual",
    template: T(`mindmap
  root((Mindmap))
    Ideas
      First idea
      Second idea
    Tasks
      Write the docs`),
  },
  {
    type: "pie",
    label: "Pie Chart",
    tier: "visual",
    template: T(`pie title Effort
    "Research" : 30
    "Design" : 20
    "Build" : 50`),
  },
  {
    type: "agentflow",
    label: "Agentflow",
    tier: "preview",
    template: T(`agentflow TB
    brief["Brief"]@{ shape: input }
    draft["Draft copy"]@{ shape: task }
    brief --> draft`),
  },
  {
    type: "usecase",
    label: "Use Case Diagram",
    tier: "preview",
    template: T(`usecase
    actor Customer("Customer")
    Login("Sign in")
    Customer --> Login`),
  },
  {
    type: "architecture",
    label: "Architecture",
    tier: "preview",
    template: T(`architecture-beta
    group app(cloud)[Application]
    service api(server)[API] in app
    service db(database)[Database] in app
    api:T -- B:db`),
  },
  {
    type: "block",
    label: "Block Diagram",
    tier: "preview",
    template: T(`block-beta
    columns 2
    A["One"] B["Two"]
    C["Three"] D["Four"]`),
  },
  {
    type: "c4",
    label: "C4 Diagram",
    tier: "preview",
    template: T(`C4Context
    title System context
    Person(user, "User", "A person")
    System(system, "The system", "Does the work")
    Rel(user, system, "Uses")`),
  },
  {
    type: "gantt",
    label: "Gantt",
    tier: "visual",
    template: T(`gantt
    title Project plan
    dateFormat YYYY-MM-DD
    section Phase 1
    Research      :a1, 2026-01-01, 10d
    Design        :after a1, 10d
    section Phase 2
    Build         :2026-01-21, 20d`),
  },
  {
    type: "timeline",
    label: "Timeline",
    tier: "visual",
    template: T(`timeline
    title History
    2020 : Idea
    2021 : Prototype
    2022 : Release`),
  },
  {
    type: "gitgraph",
    label: "GitGraph (Git) Diagram",
    tier: "preview",
    template: T(`gitGraph
    commit id: "init"
    branch develop
    commit
    commit
    checkout main
    merge develop
    commit`),
  },
  {
    type: "quadrant",
    label: "Quadrant Chart",
    tier: "visual",
    template: T(`quadrantChart
    title Priorities
    x-axis Low --> High
    y-axis Low --> High
    quadrant-1 Plan
    quadrant-2 Do first
    quadrant-3 Skip
    quadrant-4 Delegate
    Task A: [0.3, 0.6]
    Task B: [0.8, 0.2]`),
  },
  {
    type: "journey",
    label: "User Journey",
    tier: "preview",
    template: T(`journey
    title A day
    section Morning
      Wake up: 5: Me, Coffee
      Commute: 3: Me
    section Afternoon
      Work: 4: Me, Team`),
  },
  {
    type: "kanban",
    label: "Kanban",
    tier: "preview",
    template: T(`kanban
    todo[Todo]
      id1[Task one]
    doing[In progress]
      id2[Task two]
    done[Done]
      id3[Task three]`),
  },
  {
    type: "sankey",
    label: "Sankey",
    tier: "preview",
    template: T(`sankey-beta
Income,Spending,60
Income,Saving,40`),
  },
  {
    type: "xychart",
    label: "XY Chart",
    tier: "preview",
    template: T(`xychart-beta
    title "Sales"
    x-axis [jan, feb, mar]
    y-axis "Units" 0 --> 100
    bar [30, 60, 90]
    line [20, 50, 80]`),
  },
  {
    type: "radar",
    label: "Radar",
    tier: "preview",
    template: T(`radar-beta
    axis m["Math"], s["Science"]
    curve a["Alice"]{90, 80}
    max 100`),
  },
  {
    type: "treemap",
    label: "Treemap",
    tier: "preview",
    template: T(`treemap-beta
    "Root"
        "Left": 40
        "Right": 60`),
  },
  {
    type: "requirement",
    label: "Requirement Diagram",
    tier: "preview",
    template: T(`requirementDiagram
    requirement req_1 {
        id: 1
        text: The system shall work.
        risk: low
        verifymethod: test
    }
    element test_entity {
        type: simulation
    }
    test_entity - satisfies -> req_1`),
  },
  {
    type: "packet",
    label: "Packet",
    tier: "preview",
    template: T(`packet-beta
    0-15: "Source"
    16-31: "Destination"`),
  },
  {
    type: "zenuml",
    label: "ZenUML",
    tier: "preview",
    template: T(`zenuml
    Alice->Bob: Hello Bob
    Bob->Alice: Hi Alice`),
  },
  {
    type: "cynefin",
    label: "Cynefin",
    tier: "preview",
    template: T(`cynefin
    title Domains
    clear
      "Known procedure"
    complex
      "Probe and sense"
    complex --> complicated : "Pattern identified"`),
  },
  {
    type: "eventmodeling",
    label: "Event Modeling",
    tier: "preview",
    template: null,
  },
  {
    type: "ishikawa",
    label: "Ishikawa",
    tier: "preview",
    template: null,
  },
  {
    type: "railroad",
    label: "Railroad",
    tier: "preview",
    template: null,
  },
  {
    type: "treeview",
    label: "TreeView",
    tier: "preview",
    template: null,
  },
  {
    type: "venn",
    label: "Venn",
    tier: "preview",
    template: null,
  },
  {
    type: "wardley",
    label: "Wardley",
    tier: "preview",
    template: null,
  },
  {
    type: "generic",
    label: "Other (live preview)",
    tier: "preview",
    template: null,
  },
];

const DETECT: Array<[string, DiagramType]> = [
  ["flowchart", "flowchart"],
  ["graph", "flowchart"],
  ["sequencediagram", "sequence"],
  ["classdiagram", "class"],
  ["statediagram-v2", "state"],
  ["statediagram", "state"],
  ["erdiagram", "er"],
  ["mindmap", "mindmap"],
  ["pie", "pie"],
  ["gantt", "gantt"],
  ["timeline", "timeline"],
  ["gitgraph", "gitgraph"],
  ["quadrantchart", "quadrant"],
  ["journey", "journey"],
  ["kanban", "kanban"],
  ["block-beta", "block"],
  ["block", "block"],
  ["architecture-beta", "architecture"],
  ["architecture", "architecture"],
  ["c4context", "c4"],
  ["c4container", "c4"],
  ["c4component", "c4"],
  ["c4dynamic", "c4"],
  ["c4deployment", "c4"],
  ["sankey-beta", "sankey"],
  ["xychart-beta", "xychart"],
  ["radar-beta", "radar"],
  ["treemap-beta", "treemap"],
  ["treemap", "treemap"],
  ["requirementdiagram", "requirement"],
  ["packet-beta", "packet"],
  ["zenuml", "zenuml"],
  ["usecase", "usecase"],
  ["agentflow", "agentflow"],
  ["cynefin", "cynefin"],
  ["eventmodeling", "eventmodeling"],
  ["ishikawa", "ishikawa"],
  ["railroad", "railroad"],
  ["railroad-ebnf", "railroad"],
  ["treeview-beta", "treeview"],
  ["treeview", "treeview"],
  ["venn-beta", "venn"],
  ["venn", "venn"],
  ["wardley-beta", "wardley"],
  ["wardley", "wardley"],
];

/** Detect the diagram type from the first content line's keyword. */
export function detectType(text: string): DiagramType {
  for (const rawLine of text.replace(/\r\n?/g, "\n").split("\n")) {
    const t = rawLine.trim();
    if (t.length === 0) continue;
    if (t.startsWith("%%")) continue;
    if (t === "---") continue; // frontmatter open
    const first = (t.split(/\s+/)[0] ?? "").toLowerCase();
    for (const [keyword, type] of DETECT) {
      if (first === keyword) return type;
    }
    return "generic";
  }
  return "generic";
}

export function metaFor(type: DiagramType): DiagramMeta {
  return (
    DIAGRAM_TYPES.find((m) => m.type === type) ?? {
      type: "generic",
      label: "Diagram",
      tier: "preview",
      template: null,
    }
  );
}

export function tierFor(type: DiagramType): EditTier {
  return metaFor(type).tier;
}

export function templateFor(type: DiagramType): string | null {
  return metaFor(type).template;
}
