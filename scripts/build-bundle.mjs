import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");
const SKILLS_DIR = path.join(ROOT_DIR, "skills");
const README_PATH = path.join(ROOT_DIR, "README.md");
const OUT_PATH = path.join(ROOT_DIR, "src", "skills-data.json");

function walkMarkdownFiles(dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;

  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkMarkdownFiles(fullPath));
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
      results.push(fullPath);
    }
  }
  return results;
}

function scanLocalSkills() {
  const mdFiles = walkMarkdownFiles(SKILLS_DIR);
  const localSkills = [];

  for (const fullPath of mdFiles) {
    const relPath = path.relative(ROOT_DIR, fullPath).split(path.sep).join("/");
    const baseName = path.basename(fullPath);
    const skillName =
      baseName.toUpperCase() === "SKILL.MD"
        ? path.basename(path.dirname(fullPath))
        : path.basename(fullPath, path.extname(fullPath));

    let raw = "";
    try {
      raw = fs.readFileSync(fullPath, "utf8");
    } catch {
      raw = "";
    }

    const preview = raw
      .split(/\r?\n/)
      .slice(0, 12)
      .map((l) => l.trim())
      .filter(Boolean)
      .join(" ")
      .slice(0, 240);

    localSkills.push({
      name: skillName,
      path: relPath,
      source: "local",
      preview,
      content: raw.slice(0, 25000),
    });
  }

  return localSkills;
}

function parseReadmeIndex() {
  if (!fs.existsSync(README_PATH)) return [];

  const content = fs.readFileSync(README_PATH, "utf8");
  const skills = [];
  let currentCategory = "General";

  const catRe = /<h3[^>]*>(.*?)<\/h3>/i;
  const skillRe = /^\s*-\s*\*\*\[([^\]]+)\]\(([^)]+)\)\*\*\s*[-–:]?\s*(.*)$/;

  for (const line of content.split(/\r?\n/)) {
    const catMatch = line.match(catRe);
    if (catMatch) {
      currentCategory = catMatch[1].trim();
      continue;
    }
    const skillMatch = line.match(skillRe);
    if (skillMatch) {
      skills.push({
        name: skillMatch[1].trim(),
        url: skillMatch[2].trim(),
        description: skillMatch[3].trim(),
        category: currentCategory,
        source: "remote_index",
      });
    }
  }

  return skills;
}

const localSkills = scanLocalSkills();
const remoteIndex = parseReadmeIndex();

fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
fs.writeFileSync(
  OUT_PATH,
  JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      localSkills,
      remoteIndex,
    },
    null,
    2
  ),
  "utf8"
);

console.log(
  `[build-bundle] Bundled ${localSkills.length} local skills and ${remoteIndex.length} remote index entries.`
);
