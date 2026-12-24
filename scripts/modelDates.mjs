// Keep the full Models.dev snapshot out of the app. No catalog requests or provider credentials at runtime.
import { models, providers } from '@opencode-ai/models/snapshot';
import { copyFileSync, writeFileSync } from 'node:fs';

const dates = Object.create(null);
for (const [id, model] of Object.entries(models)) dates[id] = model.release_date || model.last_updated;
for (const [provider, catalog] of Object.entries(providers)) {
  for (const [id, model] of Object.entries(catalog.models)) {
    const key = `${provider}/${id}`;
    dates[key] = model.release_date || dates[key] || model.last_updated;
  }
}
writeFileSync('dist/main/model-dates.json', JSON.stringify(dates));
copyFileSync('node_modules/@opencode-ai/models/LICENSE', 'dist/main/models.dev.LICENSE');
