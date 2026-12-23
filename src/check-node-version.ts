import { readFileSync } from "node:fs";

const requiredNodeVersion = readFileSync(
	new URL("../.nvmrc", import.meta.url),
	"utf8",
).trim();

if (process.versions.node !== requiredNodeVersion) {
	throw new Error(
		`fuelr requires Node.js ${requiredNodeVersion}. You're running ${process.versions.node}. Run \`nvm install\` and \`nvm use\` from the repository root.`,
	);
}
