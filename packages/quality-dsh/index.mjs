import { isLoopbackHost } from '@deepseek-ai/dsh-host-webserver';
import { createQualityHandler, mount, navigationEntry } from '@quality-center/workbench';

export const name = 'quality-center';
export const inject = ['webServer'];
export { navigationEntry };

export function apply(ctx, {directory, links}) {
  const host = ctx.webServer;
  if (!isLoopbackHost(host.host)) throw new Error('测试中心需要本机回环地址');
  const handler = createQualityHandler({origin:host.getOrigin?.(), directory, links});
  ctx.effect(() => host.register({kind:'prefix',path:mount,handler}));
}
