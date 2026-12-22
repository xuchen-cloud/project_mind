import { FileTypeIcon as UpstreamFileTypeIcon, classifyFileType, type FileTypeIconProps } from "../upstream/client/ui-primitives/src/client/FileTypeIcon";
import { useContext } from 'react';
import { HostFileIconContext } from './host-file-icon';

export * from "../upstream/client/ui-primitives/src/client/index";

/** Keep upstream mapped artwork/context; host unknown filenames use system type icons. */
export function FileTypeIcon(props: FileTypeIconProps) {
  const FileIcon = useContext(HostFileIconContext);
  if (FileIcon && "path" in props && classifyFileType(props.path, props.context) === "other") {
    const name = props.path.slice(Math.max(props.path.lastIndexOf("/"), props.path.lastIndexOf("\\")) + 1);
    return <FileIcon name={name} size={props.size ?? 28} className={props.className} />;
  }
  return <UpstreamFileTypeIcon {...props} />;
}
