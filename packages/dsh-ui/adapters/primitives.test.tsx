import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { render, waitFor } from "@testing-library/react";
import { createPortal } from 'react-dom';
import { expect, it, vi } from "vitest";
import { FileTypeIcon } from "@deepseek-ai/dsh-client-ui-primitives";
import { FileCard } from "../upstream/client/ui-attachment/src/FileCard";
import { HostFileIconProvider } from './host-file-icon';

it("keeps mapped artwork and shares host query state for unknown cards and portals", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const load = vi.fn(async () => 'host-icon');
  function FileIcon({name,size,className}:{name:string;size?:number;className?:string}) {
    const result=useQuery({queryKey:['file-icon',name],queryFn:load,staleTime:Infinity});
    return <span data-testid="host-icon" data-name={name} data-size={size} className={className}>{result.data}</span>;
  }
  const portal=document.createElement('div');document.body.append(portal);
  const view = render(<QueryClientProvider client={client}><HostFileIconProvider value={FileIcon}>
    <FileTypeIcon path="folder/sheet.xlsx" size={20} />
    <FileCard name="drawing.unknown124" bytes={123} state="ready" labels={{ label: "待发送文件", remove: "移除文件", uploading: "上传中", failed: "上传失败", retry: "重试" }} onRemove={() => {}} onRetry={() => {}} />
    {createPortal(<FileTypeIcon path="folder\\drawing.unknown124" size={16} className="portal-icon" />,portal)}
  </HostFileIconProvider></QueryClientProvider>);
  await waitFor(()=>expect(load).toHaveBeenCalledTimes(1));
  expect(view.container.querySelector('[data-file-type-mark]')).not.toBeNull();
  expect(view.getAllByTestId('host-icon')).toHaveLength(2);
  expect(portal.querySelector('[data-name="drawing.unknown124"]')).toHaveAttribute('data-size','16');
  expect(portal.querySelector('.portal-icon')).not.toBeNull();
  view.unmount();portal.remove();client.clear();
});

it('uses original upstream unknown icons when no host component is supplied',()=>{
 const view=render(<FileTypeIcon path="unknown.zzyy" size={18}/>);
 expect(view.container.querySelector('svg')).not.toBeNull();
 expect(view.queryByTestId('host-icon')).toBeNull();
});
