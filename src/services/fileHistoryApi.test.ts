import { expect, it, vi } from "vitest";
import { exportFileHistory } from "./fileHistoryApi";
const command = vi.hoisted(()=>vi.fn());
vi.mock("./desktopApi",()=>({desktopApi:{fileCommand:command}}));
const binding={workspaceId:"w",generation:"g"};
const object={workspaceId:"w",scope:{kind:"workspace" as const},kind:"file" as const,id:"12"};
const version={id:"34",versionNumber:2,contentHash:"sha256:exact",name:"report.md",createdAt:"",
  isCurrent:false,isImportant:false,displayName:null,metadataRevision:0};
it("exports only the pinned version and chosen path and rejects an unverified snapshot before IPC",async()=>{
  await expect(exportFileHistory(binding,object,{...version,contentHash:null},"/out.md")).rejects.toThrow(/校验/);
  expect(command).not.toHaveBeenCalled();
  command.mockResolvedValue("/out.md");
  await expect(exportFileHistory(binding,object,version,"/out.md")).resolves.toBe("/out.md");
  expect(command).toHaveBeenCalledWith("file_history_export",{binding,input:{object,versionId:"34",versionNumber:2,expectedContentHash:"sha256:exact",destination:"/out.md"}});
});
