import { buildApp } from './app.js';
import { loadConfig } from './config.js';

async function main() {
  const config = loadConfig();
  const server = await buildApp({ config });

  const shutdown = async () => {
    await server.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await server.app.listen({ port: config.port, host: config.host });
}

main().catch((err) => {
  console.error('服务启动失败:', err);
  process.exit(1);
});
