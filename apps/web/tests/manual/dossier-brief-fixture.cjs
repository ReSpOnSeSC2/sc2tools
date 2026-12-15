/* Synthetic Next/Clerk/socket boundaries around real chrome, analyzer, dossier and SWR consumers. */
const fs = require('node:fs'), esbuild = require('esbuild');
const root = process.cwd(); fs.mkdirSync('.tmp', { recursive: true });
const boundaries = {
  '@sentry/nextjs': `export function captureException(){}export function captureMessage(){}export function addBreadcrumb(){}`,
  'next/navigation': `import{useSyncExternalStore}from'react';const subscribe=fn=>{addEventListener('fixture-navigation',fn);return()=>removeEventListener('fixture-navigation',fn)};const router={push(href){history.pushState({},'',href);dispatchEvent(new Event('fixture-navigation'))},replace(href){history.replaceState(history.state,'',href);dispatchEvent(new Event('fixture-navigation'))},prefetch(){},back(){history.back()}};export function useRouter(){return router}export function usePathname(){return useSyncExternalStore(subscribe,()=>location.pathname)}export function useSearchParams(){return new URLSearchParams(location.search)}`,
  'next/link': `import React from'react';export default function Link({children,href,prefetch,scroll,replace,...props}){return <a href={href} {...props}>{children}</a>}`,
  'next/image': `import React from'react';export default function Image({fill,priority,unoptimized,loader,quality,...props}){return <img {...props}/>} `,
  // Match the App Router. Default dynamic imports suspend at the nearest
  // parent boundary when their code isn't ready on the first profile render.
  'next/dynamic': `import React from'react';export default function dynamic(loader,options){
    const Lazy=React.lazy(()=>new Promise(resolve=>setTimeout(resolve,40)).then(loader).then(mod=>typeof mod==='function'?{default:mod}:mod));
    if(options?.ssr!==false&&!options?.loading)return Lazy;
    return props=><React.Suspense fallback={options?.loading?.()||null}><Lazy {...props}/></React.Suspense>
  }`,
  '@clerk/nextjs': `import React from'react';const auth={isLoaded:true,isSignedIn:true,userId:'synthetic-local-fixture',getToken:async()=> 'synthetic-local-token'};export function useAuth(){return auth}export function useUser(){return{...auth,user:{id:auth.userId,publicMetadata:{}}}}export const SignedIn=({children})=>children,SignedOut=()=>null,ClerkLoading=()=>null,ClerkLoaded=({children})=>children;export function UserButton(){return <button type="button" aria-label="Fixture account">J</button>}UserButton.MenuItems=({children})=>children;UserButton.Action=()=>null;UserButton.Link=()=>null;export function useClerk(){return{signOut:async()=>{}}}`,
  '@/lib/useUserSocket': `export function useUserSocket(){}`,
};
fs.writeFileSync('.tmp/dossier-brief-fixture.tsx', `import React from'react';import{createRoot}from'react-dom/client';import{SWRConfig}from'swr';import{usePathname}from'next/navigation';import{AppChrome}from'@/components/chrome/AppChrome';import{AnalyzerProvider}from'@/components/AnalyzerProvider';import{ProfileView}from'@/components/analyzer/ProfileView';import{useFilters}from'@/lib/filterContext';localStorage.setItem('analyzer.filters',JSON.stringify({preset:'custom',since:'2026-10-01T00:00:00.000Z',until:'2026-10-25T00:00:00.000Z',race:'P',game_size:'1v1',map_pool:'ladder'}));function Dossier(){const path=usePathname(),{filters}=useFilters();return <><output hidden data-fixture-global-scope>{JSON.stringify(filters)}</output><div data-fixture-dossier className="min-w-0 p-3 sm:p-6"><ProfileView pulseId={decodeURIComponent(path.split('/').pop())} onBack={()=>{}}/></div></>}function Preview(){return <SWRConfig value={{provider:()=>new Map(),shouldRetryOnError:false,revalidateOnFocus:false}}><AppChrome><AnalyzerProvider><React.Suspense fallback={<p>Loading route</p>}><Dossier/></React.Suspense></AnalyzerProvider></AppChrome></SWRConfig>}createRoot(document.getElementById('root')).render(<Preview/>);`);
const plugin = { name: 'explicit-local-boundaries', setup(build) {
  build.onResolve({ filter: /.*/ }, args => boundaries[args.path] ? { path: args.path, namespace: 'fixture' } : undefined);
  build.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ loader: 'tsx', resolveDir: root, contents: boundaries[args.path] }));
} };
esbuild.build({ entryPoints: ['.tmp/dossier-brief-fixture.tsx'], bundle: true, outfile: '.tmp/dossier-brief-fixture.js', alias: { '@': root }, plugins: [plugin], jsx: 'automatic', define: { 'process.env': '{}', 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_API_BASE': '"http://127.0.0.1:3234"', 'process.env.NEXT_PUBLIC_REVIEWS_ENABLED': '"on"' }, logLevel: 'warning' }).catch(error => { console.error(error); process.exitCode = 1; });
