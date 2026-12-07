import { defineConfig } from '@playwright/test';

// Testes de lógica pura (tests/unit) — sem servidor nem banco, por isso fora
// do playwright.config.ts (que sobe o servidor de teste). Rodar: npm run test:unit
export default defineConfig({
  testDir: './tests/unit',
  timeout: 10_000,
  reporter: [['list']],
});
