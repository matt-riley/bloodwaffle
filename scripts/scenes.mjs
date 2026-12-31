import { writeFile } from "node:fs/promises";

// One pixel per character. Keep the two appearances on the same grid.
const scenes = [
  [
    "................................",
    "................................",
    "....r...........................",
    "...rrr...##############.........",
    "....r...#wwwwwwwwwwwwws#........",
    ".......#wwwwwwwwwwwwwsss#.......",
    ".......#w###########wsss#.......",
    ".......#w#ppppppppp#wsss#...r...",
    ".......#w#ppwpppwpp#wsss#..rrr..",
    ".......#w#ppwpppwpp#wsss#...r...",
    ".......#w#ppppppppp#wsss#.......",
    ".......#w#ppwpppwpp#wsss#.......",
    ".......#w#pppwwwppp#wsss#.......",
    ".......#w###########wsss#.......",
    ".......#wwwwwwwwwwwwwws######...",
    ".......#wwwwwwwwwrrwww#gggggg#..",
    ".......################gpgpgpg#.",
    "......#wwwwwwwwwwwwww#gggggggg#.",
    ".....#wwpspspspspspsw#gpgpgpgg#.",
    "....#wwwwwwwwwwwwwww#gggggggg#..",
    "...#wwspsppppppppspw#gpgpgpgg#..",
    "...##################ggggggg#...",
    ".....sssssssssssssss########....",
    "................................",
  ],
  [
    "................................",
    "................................",
    "................................",
    "................................",
    "................................",
    ".........................r......",
    "........................rrr.....",
    ".........................r......",
    "................................",
    ".......##################.......",
    "......#wwwwwwwwwwwwwwwwww#......",
    "......#wssssssssssssssssw#......",
    ".....#wssssssssssssssssssw#.....",
    ".....#wssssssssssssssssssw#.....",
    "....#wssssssssssssssssssssw#....",
    "....##########ssss##########....",
    "....#wwwwwwwww#ss#wwwwwwwww#....",
    "....#wwwwwwwwww##wwwwwwwwww#....",
    "....#wwwwwwwwwggggwwwwwwwww#....",
    "....#ssssssssssssssssssssss#....",
    "....########################....",
    "......ssssssssssssssssssss......",
    "................................",
    "................................",
  ],
  [
    "................................",
    "................................",
    "................................",
    "......................##........",
    "....................##ww#.......",
    "...................#wwwww#......",
    "..................#wwwwww#......",
    ".................#wwwwww###.....",
    ".................####gg#.##.....",
    "....r..............####..#......",
    "...rrr..................#.......",
    "....r..................#........",
    ".............s.s.......#........",
    "..............s.........#.......",
    ".....#######....s.......#.......",
    "....#wwwwww#........s....#......",
    "....#########..######....#......",
    ".....#gggggg#..#rrrw##...#......",
    "....#########..#rrrw##..###.....",
    "....#wwwwwws#..#rrrw#..#www#....",
    "...##########################...",
    "...#gggggggggggggggggggggggg#...",
    "...##########################...",
    "................................",
  ],
];

const palette = {
  "#": ["271A21", "C9B8BF"],
  p: ["281C27", "281C27"],
  w: ["FCF9F5", "F8F0EC"],
  s: ["E4D9D3", "89747A"],
  g: ["F6B946", "F6B946"],
  r: ["B9331B", "FF8265"],
};

const paths = [];
for (const theme of [0, 1]) {
  for (const [symbol, colors] of Object.entries(palette)) {
    let path = "";
    for (const [tile, rows] of scenes.entries()) {
      if (rows.length !== 24 || rows.some((row) => row.length !== 32))
        throw new Error("Expected a 32 × 24 grid");
      for (const [y, row] of rows.entries()) {
        for (const run of row.matchAll(/(.)\1*/g)) {
          if (run[0][0] !== symbol) continue;
          const width = run[0].length;
          path += `M${tile * 32 + run.index} ${theme * 24 + y}h${width}v1h-${width}z`;
        }
      }
    }
    paths.push(`  <path fill="#${colors[theme]}" d="${path}"/>`);
  }
}
await writeFile(
  "web/computer.svg",
  [
    '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="48" viewBox="0 0 96 48" shape-rendering="crispEdges">',
    ...paths,
    "</svg>",
    "",
  ].join("\n"),
);
