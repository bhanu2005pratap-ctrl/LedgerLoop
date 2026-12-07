import { cloneElement, isValidElement, useId } from 'react';

function attachControlId(node, id) {
  if (Array.isArray(node)) return node.map((child) => attachControlId(child, id));
  if (!isValidElement(node)) return node;

  const isControl = (
    (typeof node.type === 'string' && ['input', 'select', 'textarea'].includes(node.type)) ||
    (typeof node.type === 'function' && ['TextInput', 'SelectInput'].includes(node.type.displayName || node.type.name))
  );

  if (isControl) return cloneElement(node, { id: node.props.id || id });
  if (!node.props.children) return node;

  return cloneElement(node, {}, attachControlId(node.props.children, id));
}

export function FormField({ label, hint, error, children, className = '' }) {
  const controlId = useId();
  return (
    <div className={`form-field ${className}`.trim()}>
      {label && <label className="field-label" htmlFor={controlId}>{label}</label>}
      {attachControlId(children, controlId)}
      {error && <span className="field-error">{error}</span>}
      {!error && hint && <span className="field-hint">{hint}</span>}
    </div>
  );
}

export function TextInput({ className = '', ...props }) {
  return <input className={`text-input ${className}`.trim()} {...props} />;
}

TextInput.displayName = 'TextInput';

export function SelectInput({ className = '', children, ...props }) {
  return (
    <select className={`text-input select-input ${className}`.trim()} {...props}>
      {children}
    </select>
  );
}

SelectInput.displayName = 'SelectInput';
