import type { Component, JSX } from "solid-js"

export interface PromptEditorSurfaceProps {
  mode: "normal" | "shell"
  placeholder: string
  ref?: (el: HTMLDivElement) => void
  onInput?: JSX.EventHandler<HTMLDivElement, InputEvent>
  onPaste?: JSX.EventHandler<HTMLDivElement, ClipboardEvent>
  onCompositionStart?: JSX.EventHandler<HTMLDivElement, CompositionEvent>
  onCompositionEnd?: JSX.EventHandler<HTMLDivElement, CompositionEvent>
  onBlur?: JSX.EventHandler<HTMLDivElement, FocusEvent>
  onKeyDown?: JSX.EventHandler<HTMLDivElement, KeyboardEvent>
  onMouseDown?: JSX.EventHandler<HTMLDivElement, MouseEvent>
  onClick?: JSX.EventHandler<HTMLDivElement, MouseEvent>
}

/**
 * Editable prompt textbox surface shared by normal and shell composer modes.
 *
 * Browser spellcheck stays unconditionally disabled in every mode so technical
 * tokens, file paths, and shell commands are never underlined as misspellings.
 */
export const PromptEditorSurface: Component<PromptEditorSurfaceProps> = (props) => {
  return (
    <div
      data-component="prompt-input"
      ref={props.ref}
      role="textbox"
      aria-multiline="true"
      aria-label={props.placeholder}
      contenteditable="true"
      autocapitalize={props.mode === "normal" ? "sentences" : "off"}
      autocorrect={props.mode === "normal" ? "on" : "off"}
      spellcheck={false}
      inputMode="text"
      // @ts-expect-error
      autocomplete="off"
      onInput={props.onInput}
      onPaste={props.onPaste}
      onCompositionStart={props.onCompositionStart}
      onCompositionEnd={props.onCompositionEnd}
      onBlur={props.onBlur}
      onKeyDown={props.onKeyDown}
      onMouseDown={props.onMouseDown}
      onClick={props.onClick}
      classList={{
        "select-text": true,
        "min-h-[52px] w-full px-4 pt-4 pb-2 focus:outline-none whitespace-pre-wrap leading-5 text-[length:var(--font-size-base)] font-[440] text-v2-text-text-base": true,
        "[&_[data-type=file]]:text-syntax-property": true,
        "[&_[data-type=agent]]:text-syntax-type": true,
        "font-mono!": props.mode === "shell",
      }}
    />
  )
}
