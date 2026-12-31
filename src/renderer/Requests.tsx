import { useLayoutEffect, useRef, useState } from 'react';
import type { UiAnswer, UiRequest } from '../shared/types.ts';
import { buildForm, readForm } from './form.ts';

interface Props {
  request: UiRequest;
  onAnswer: (answer: UiAnswer) => void;
}

function FormRequest({ request, onAnswer }: Props) {
  const holder = useRef<HTMLDivElement>(null);
  const send = () => {
    const form = holder.current!.querySelector('form')!;
    if (form.reportValidity()) onAnswer({ data: readForm(form) });
  };
  useLayoutEffect(() => holder.current!.replaceChildren(buildForm(request.html ?? '')), [request]);
  return (
    <>
      <div
        className="ask-form"
        ref={holder}
        onSubmit={event => {
          event.preventDefault();
          send();
        }}
      />
      <div className="row">
        <button className="primary" onClick={send}>
          Send answer
        </button>
        <button onClick={() => onAnswer({ cancelled: true })}>Dismiss</button>
      </div>
    </>
  );
}

function TextRequest({ request, onAnswer }: Props) {
  const [text, setText] = useState(request.prefill ?? '');
  const field = {
    value: text,
    autoFocus: true,
    placeholder: request.placeholder,
    'aria-label': request.title ?? 'Answer',
    onChange: (event: { target: { value: string } }) => setText(event.target.value),
  };
  return (
    <form
      onSubmit={event => {
        event.preventDefault();
        onAnswer({ value: text });
      }}
    >
      {request.method === 'editor' ? <textarea rows={6} {...field} /> : <input type={request.secret ? 'password' : 'text'} {...field} />}
      <div className="row">
        <button className="primary">Send</button>
        <button type="button" onClick={() => onAnswer({ cancelled: true })}>
          Dismiss
        </button>
      </div>
    </form>
  );
}

export function Request({ request, onAnswer }: Props) {
  const change = request.isolatedChange;
  if (change) {
    return (
      <section className="request" aria-label="Review isolated worker change">
        <div className="request-title">Review isolated worker change</div>
        <code className="request-title">{change.path}</code>
        <div className="change-preview" tabIndex={0}>
          <strong>Before</strong>
          {change.before === null ? <p className="faint">New file</p> : <pre>{change.before}</pre>}
          <strong>After</strong>
          <pre>{change.after}</pre>
        </div>
        <div className="row">
          <button type="button" onClick={() => onAnswer({ confirmed: false })}>
            Reject
          </button>
          <button type="button" className="primary" onClick={() => onAnswer({ confirmed: true })}>
            Apply change
          </button>
        </div>
      </section>
    );
  }
  return (
    <section className="request" aria-label="The orchestrator needs an answer">
      {request.title && <div className="request-title">{request.title}</div>}
      {request.message && <p>{request.message}</p>}
      {request.method === 'form' && <FormRequest request={request} onAnswer={onAnswer} />}
      {(request.method === 'input' || request.method === 'editor') && <TextRequest request={request} onAnswer={onAnswer} />}
      {request.method === 'confirm' && (
        <div className="row">
          <button className="primary" onClick={() => onAnswer({ confirmed: true })}>
            Yes
          </button>
          <button onClick={() => onAnswer({ confirmed: false })}>No</button>
        </div>
      )}
      {request.method === 'select' && (
        <div className="options">
          {request.options?.map((option, index) => (
            <button key={option} onClick={() => onAnswer({ value: option })}>
              {option}
              {request.optionDetails?.[index]?.description && <span className="faint">{request.optionDetails[index].description}</span>}
            </button>
          ))}
          {!request.approval && (
            <button className="link" onClick={() => onAnswer({ cancelled: true })}>
              Dismiss
            </button>
          )}
        </div>
      )}
    </section>
  );
}
