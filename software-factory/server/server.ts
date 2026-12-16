import { createApp, server } from '@databricks/appkit';
import { setupFactoryRoutes } from './routes/factory-routes';
import { protectServer } from './security';

createApp({
  plugins: [server()],
  onPluginsReady(appkit) {
    appkit.server.extend((app) => {
      app.disable('x-powered-by');
    });
    setupFactoryRoutes(appkit);
  },
})
  .then((appkit) => protectServer(appkit.server.getServer()))
  .catch(console.error);
