import { Hono } from "hono";
import { auth, type AppEnv } from "./auth";
import { api } from "./rooms";

export { RoomDO } from "./room-do";

const app = new Hono<AppEnv>();

app.route("/auth", auth);
app.route("/api", api);

// Anything else under /auth or /api that no route matched.
app.notFound((c) => c.json({ error: "not_found" }, 404));
app.onError((err, c) => {
  console.error(err);
  return c.json({ error: "internal_error" }, 500);
});

export default app satisfies ExportedHandler<Env>;
