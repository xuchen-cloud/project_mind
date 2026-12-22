import {beforeEach,expect,it,vi} from "vitest";
import {createFileDropBatch} from "./fileDropApi";
import {fileDropInputs,type FileDropPlan} from "./fileDropPlanApi";
import {internalMoveInputs,type MoveEntry} from "./fileMoveApi";
const command=vi.hoisted(()=>vi.fn());
vi.mock("./desktopApi",()=>({desktopApi:{fileCommand:command}}));
const binding={workspaceId:"w",generation:"g"};
const move:MoveEntry={
 source:{sourceRelative:"a/memo.md",documentId:9,expectedVersionNumber:3},renamed:true,problem:null,
 operation:{object:{workspaceId:"w",kind:"file",id:"9",scope:{kind:"workspace"}},generation:"g",sourceRelative:"a/memo.md",targetRelative:"b/memo (2).md",sourceParentIdentity:"a",targetParentIdentity:"b",sourceStamp:"stamp",expectedVersionNumber:3,expectedContentHash:"h"}
};
const external={sourcePath:"/outside/a.md",relativePath:"a.md",sourceStamp:"stamp",directory:false,problem:null,modifiedMs:null,size:3,conflict:null,canMove:true,moveProof:"proof"};
const plan:FileDropPlan={parentIdentity:"root",entries:[external]};
beforeEach(()=>command.mockReset().mockImplementation(async cmd=>cmd==="file_drop_prepare"?{intentId:"freeze"}:cmd==="file_move_reviewed"?{object:move.operation!.object,versionNumber:3,relativePath:"b/memo (2).md",contentHash:"h",state:"ready"}:{documentId:7,versionNumber:1,noChange:false,cleanupWarning:null}));
it("keeps a stable move request through uncertain response and never imports a second document",async()=>{
  const inputs=internalMoveInputs([move,{...move,operation:null,problem:"文件已改变"}],new Set());
  expect(inputs).toHaveLength(1);
  command.mockRejectedValueOnce({code:"IO_FAILED",details:{movePending:true}});
  const batch=createFileDropBatch(binding,inputs);
  expect((await batch.run())[0]).toMatchObject({status:"error",uncertain:true});
  expect((await batch.run())[0]).toMatchObject({status:"moved",destination:"b/memo (2).md",versionNumber:3});
  await batch.run();
  expect(command).toHaveBeenCalledTimes(2);
  expect(command.mock.calls[1]).toEqual(command.mock.calls[0]);
  expect(command.mock.calls[0][0]).toBe("file_move_reviewed");
  expect(internalMoveInputs([move],new Set([0]))).toHaveLength(0);
});
it("does not silently replay a rejected move, and exposes the exact original selection to recheck",async()=>{
  command.mockRejectedValueOnce({code:"REVISION_CONFLICT",message:"目标被占用"});
  const batch=createFileDropBatch(binding,internalMoveInputs([move],new Set()));
  await batch.run();
  expect((await batch.run())[0]).toMatchObject({status:"error",uncertain:false,recheckParent:"b",moveSource:move.source});
  expect(command).toHaveBeenCalledOnce();
});
it("only sends move after explicit confirmation and keeps ineligible entries copy-only",async()=>{
  await createFileDropBatch(binding,fileDropInputs(plan,{},null,"")).run();
  expect(command.mock.calls[0][1].sourceDisposition).toBe("copy");
  expect(command.mock.calls[0][1].moveProof).toBeUndefined();
  const mixed={...plan,entries:[external,{...external,relativePath:"work.md",sourcePath:"/workspace/work.md",canMove:false,moveProof:null}]};
  await createFileDropBatch(binding,fileDropInputs(mixed,{},null,"",true)).run();
  expect(command.mock.calls[2][1]).toMatchObject({sourceDisposition:"move",moveProof:"proof"});
  expect(command.mock.calls[4][1].sourceDisposition).toBe("copy");
});
it("keeps target success and cleanup warning without retrying source cleanup",async()=>{
  command.mockResolvedValueOnce({intentId:"freeze"}).mockResolvedValueOnce({versionNumber:1,noChange:false,cleanupWarning:"源文件保留在 /outside/a.md"});
  const batch=createFileDropBatch(binding,fileDropInputs(plan,{},null,"",true));
  expect((await batch.run())[0]).toMatchObject({status:"success",moveRequested:true,result:{cleanupWarning:expect.stringContaining("/outside/a.md")}});
  await batch.run();
  expect(command).toHaveBeenCalledTimes(2);
});
