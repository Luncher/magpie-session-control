import {readFileSync} from "node:fs";
export const onlinePaths = JSON.parse(readFileSync(new URL("./online-paths.json", import.meta.url), "utf8"));
