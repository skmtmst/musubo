import {fileURLToPath} from 'node:url';
import {defineConfig,mergeConfig} from 'vite';
import preview from './vite.preview.config';
export default mergeConfig(preview,defineConfig({root:fileURLToPath(new URL('../../scripts/visual-qa/liff-preview-match',import.meta.url)),base:'/',build:{target:'esnext'},resolve:{alias:{'react-router-dom':fileURLToPath(new URL('./node_modules/react-router-dom',import.meta.url)),'react':fileURLToPath(new URL('./node_modules/react',import.meta.url)),'react-dom':fileURLToPath(new URL('./node_modules/react-dom',import.meta.url)),'@line-crm/shared':fileURLToPath(new URL('./node_modules/@line-crm/shared',import.meta.url))}},server:{fs:{allow:[fileURLToPath(new URL('../..',import.meta.url))]}}}));
