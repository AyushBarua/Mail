const SVG = "http://www.w3.org/2000/svg";
const STROKE = 1.8;

const SHAPES = {
  mail: ["rect 3 5 18 14 2.5", "M3.5 7.5 12 13l8.5-5.5"],
  write: ["M4 20h4L19.5 8.5a2.1 2.1 0 0 0-3-3L5 17v3z", "M14.5 7.5l3 3"],
  plus: ["M12 5v14", "M5 12h14"],
  calendar: ["rect 3.5 5 17 15.5 2.5", "M3.5 10h17", "M8 3v4", "M16 3v4"],
  video: ["rect 3 6.5 12.5 11 2.5", "M15.5 10.5 21 7.5v9l-5.5-3"],
  send: ["M20.5 3.5 10 14", "M20.5 3.5 14 20.5l-4-6.5-6.5-4z"],
  clip: ["M20 11.5l-8.2 8.2a5 5 0 0 1-7.1-7.1l8.6-8.6a3.4 3.4 0 0 1 4.8 4.8l-8.4 8.4a1.7 1.7 0 0 1-2.4-2.4l7.6-7.6"],
  eye: ["M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z", "circle 12 12 3"],
  download: ["M12 4v11", "M7 10.5l5 5 5-5", "M5 20h14"],
  forward: ["M14 6l6 6-6 6", "M20 12H10a6 6 0 0 0-6 6v1"],
  inbox: ["M3 13.5 5.8 5.5h12.4l2.8 8V19H3z", "M3 13.5h5.2l1.3 2.5h5l1.3-2.5H21"],
  starred: ["M12 3.8l2.5 5.2 5.6.8-4 3.9 1 5.6-5.1-2.7-5.1 2.7 1-5.6-4-3.9 5.6-.8z"],
  drafts: ["M6 3h8.5L19 7.5V21H6z", "M14 3v5h5", "M9 13h7", "M9 17h5"],
  sent: ["M21 3 3 10.5l7.2 3L13.5 21z", "M10.2 13.5 21 3"],
  archive: ["rect 3 4.5 18 4.5 1", "M5 9v10.5h14V9", "M10 13h4"],
  junk: ["circle 12 12 8.5", "M6 6l12 12"],
  trash: ["M4 7h16", "M9.5 7V4.5h5V7", "M6.5 7l1 13h9l1-13", "M10 11v5.5", "M14 11v5.5"],
  folder: ["M3 6.5h6.5l2 2.5H21v10.5H3z"],
  settings: ["M4 7h9", "M17 7h3", "circle 15 7 2", "M4 17h3", "M11 17h9", "circle 9 17 2"],
};

const FOLDER_SHAPE = {
  "\\Inbox": "inbox", "\\Flagged": "starred", "\\Drafts": "drafts", "\\Sent": "sent",
  "\\Archive": "archive", "\\Junk": "junk", "\\Trash": "trash",
};

const make = (tag, attrs) => {
  const n = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
};

function part(spec) {
  const [kind, ...n] = spec.split(" ");
  if (kind === "rect") return make("rect", { x: n[0], y: n[1], width: n[2], height: n[3], rx: n[4] || 0 });
  if (kind === "circle") return make("circle", { cx: n[0], cy: n[1], r: n[2] });
  return make("path", { d: spec });
}

export function icon(name) {
  const svg = make("svg", {
    class: "ic", viewBox: "0 0 24 24", "aria-hidden": "true",
    fill: "none", stroke: "currentColor", "stroke-width": STROKE, "stroke-linecap": "round", "stroke-linejoin": "round",
  });
  for (const spec of SHAPES[name] || SHAPES.folder) svg.append(part(spec));
  return svg;
}

export const folderIcon = (special) => icon(FOLDER_SHAPE[special] || "folder");
