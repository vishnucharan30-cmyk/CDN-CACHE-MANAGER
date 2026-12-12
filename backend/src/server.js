import { createApp } from './app.js';

const PORT = Number.parseInt(process.env.PORT || '4000', 10);

const { app, configStore } = createApp();

app.listen(PORT, () => {
  const config = configStore.getConfig();
  console.log(`SmartCache proxy listening on http://localhost:${PORT}`);
  console.log(`Active eviction policy: ${config.policy}`);
  console.log(`Allowed origins: ${config.allowedOrigins.join(', ')}`);
});
