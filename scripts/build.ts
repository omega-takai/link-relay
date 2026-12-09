import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const srcDir = path.join(rootDir, 'src');
const distDir = path.join(rootDir, 'dist');
const tscBinPath = path.join(rootDir, 'node_modules', 'typescript', 'bin', 'tsc');

// 1. 既存の dist/ をクリーンアップ
rmSync(distDir, { recursive: true, force: true });

// 2. src/**/*.ts を dist/**/*.js にコンパイル
execFileSync(process.execPath, [tscBinPath, '-p', path.join(rootDir, 'tsconfig.build.json')], {
  cwd: rootDir,
  stdio: 'inherit'
});

// 3. .env.local が存在し、Googleフォーム設定が記載されている場合は dist/ へ初期送信先を注入
const envLocalPath = path.join(rootDir, '.env.local');
if (existsSync(envLocalPath)) {
  const envVars = parseEnv(readFileSync(envLocalPath, 'utf8'));
  const endpointUrl = envVars.DEFAULT_GFORM_ENDPOINT_URL?.trim();
  const urlFieldKey = envVars.DEFAULT_GFORM_URL_FIELD_KEY?.trim();

  if (endpointUrl && urlFieldKey) {
    const defaultDestinations = [
      {
        id: 'default-google-form',
        name: envVars.DEFAULT_GFORM_NAME?.trim() || 'デフォルトGoogleフォーム',
        type: 'google_form',
        enabled: true,
        viewformUrl: envVars.DEFAULT_GFORM_VIEWFORM_URL?.trim() || '',
        endpointUrl,
        urlFieldKey,
        urlFieldLabel: envVars.DEFAULT_GFORM_URL_FIELD_LABEL?.trim() || '',
        extraFields: []
      }
    ];

    const distDefaultDestPath = path.join(distDir, 'shared', 'default-destinations.js');
    writeFileSync(
      distDefaultDestPath,
      `export const DEFAULT_DESTINATIONS = ${JSON.stringify(defaultDestinations, null, 2)};\n`,
      'utf8'
    );
    console.log('Injected default destination from .env.local into dist/shared/default-destinations.js');
  }
}

// 4. 静的アセットを dist/ にコピー
cpSync(path.join(rootDir, 'manifest.json'), path.join(distDir, 'manifest.json'));
cpSync(path.join(rootDir, 'icons'), path.join(distDir, 'icons'), { recursive: true });

for (const page of ['popup', 'options'] as const) {
  const targetDir = path.join(distDir, page);
  mkdirSync(targetDir, { recursive: true });
  cpSync(path.join(srcDir, page, `${page}.html`), path.join(targetDir, `${page}.html`));
  cpSync(path.join(srcDir, page, `${page}.css`), path.join(targetDir, `${page}.css`));
}

console.log('Build completed: dist/');
