import { openApp } from "../../src/app/index.ts";

const app = await openApp(process.env.PROFILE ?? "");
try {
  await app.execute(JSON.parse(process.env.ACTIVATION ?? "null"));
} finally {
  await app.close();
}
