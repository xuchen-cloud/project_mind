import {useState} from 'react';
import {Button} from '../../ui/components/Button';
import './FileEditError.css';

/** Dismiss only the presentation: the editor retains its failure and draft. */
export function FileEditError({message, onRetry, retryDisabled = false}: {
  message: string;
  onRetry?: () => void;
  retryDisabled?: boolean;
}) {
  const [closed, setClosed] = useState(false);
  return <div className="file-edit-error">
    {closed ? <Button type="button" size="sm" variant="ghost" onClick={() => setClosed(false)}>查看错误</Button> : <>
      <p role="alert">{message}</p>
      <div className="file-edit-error__actions">
        {onRetry ? <Button type="button" size="sm" variant="ghost" disabled={retryDisabled} onClick={onRetry}>重试保存</Button> : null}
        <Button type="button" size="sm" variant="ghost" onClick={() => setClosed(true)}>关闭提示</Button>
      </div>
    </>}
  </div>;
}
