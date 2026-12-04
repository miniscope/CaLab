// Node loader hook for running app TS modules outside Vite: JSON imports without
// `with { type: 'json' }` are loaded as JSON. Use: node --import ./json_import_hook.mjs ...
import { registerHooks } from 'node:module';

registerHooks({
  load(url, context, next) {
    if (url.endsWith('.json'))
      return next(url, {
        ...context,
        importAttributes: { ...context.importAttributes, type: 'json' },
      });
    return next(url, context);
  },
});
