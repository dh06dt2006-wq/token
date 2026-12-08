// Serve the app locally: node tests/serve.mjs  →  http://127.0.0.1:<port>/
import { startServer } from "./helpers.mjs";
const { url } = await startServer(Number(process.env.PORT) || 8000);
console.log("FPT Chat:", url);
