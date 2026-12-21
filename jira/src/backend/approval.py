"""Out-of-band, fail-closed local approval. Never accepts selections from the MCP client."""
import json
import unicodedata


def _display(value):
    value = json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False)
    return ''.join(ch if ch in '\n\t' or unicodedata.category(ch) not in ('Cc', 'Cf', 'Cs')
                   else '\\u%04x' % ord(ch) for ch in value)


def choose(target, rows, cancelled, required=()):
    """rows is [(id, label, exact preview)]; all checkboxes begin unchecked."""
    if cancelled():
        return set()
    root = None
    selected = set()
    try:
        import tkinter as tk
        from tkinter import ttk
        root = tk.Tk()
        root.title('Jira MCP — 确认实际修改')
        root.geometry('850x650')
        root.minsize(640, 450)
        root.attributes('-topmost', True)
        ttk.Label(root, text=_display(target), wraplength=800, justify='left', padding=10).pack(fill='x')
        ttk.Label(root, text='仅提交勾选项；取消、超时或关闭不会提交。Jira 自身的工作流或自动化仍可能生效。', padding=(10, 0, 10, 8)).pack(anchor='w')
        footer = ttk.Frame(root, padding=10)
        footer.pack(side='bottom', fill='x')
        area = ttk.Frame(root)
        area.pack(fill='both', expand=True, padx=10)
        canvas = tk.Canvas(area, highlightthickness=0)
        scrollbar = ttk.Scrollbar(area, command=canvas.yview)
        canvas.configure(yscrollcommand=scrollbar.set)
        scrollbar.pack(side='right', fill='y')
        canvas.pack(side='left', fill='both', expand=True)
        body = ttk.Frame(canvas)
        win = canvas.create_window((0, 0), window=body, anchor='nw')
        body.bind('<Configure>', lambda _: canvas.configure(scrollregion=canvas.bbox('all')))
        canvas.bind('<Configure>', lambda event: canvas.itemconfigure(win, width=event.width))
        root.bind_all('<MouseWheel>', lambda event: canvas.yview_scroll(-int(event.delta / 120), 'units'))
        boxes = {}
        required = set(required)
        for ident, label, preview in rows:
            boxes[ident] = tk.BooleanVar(root, False)
            ttk.Checkbutton(body, text=label + ('（必选）' if ident in required else ''), variable=boxes[ident]).pack(anchor='w', pady=(5, 0))
            val = _display(preview)
            lines = sum(max(1, (len(line) + 69) // 70) for line in val.split('\n'))
            preview_frame = ttk.Frame(body)
            preview_frame.pack(fill='x', padx=(24, 6), pady=(0, 6))
            txt = tk.Text(preview_frame, height=min(12, max(2, lines)), wrap='char', takefocus=True)
            inside = ttk.Scrollbar(preview_frame, command=txt.yview)
            inside.pack(side='right', fill='y')
            txt.configure(yscrollcommand=inside.set)
            txt.insert('1.0', val)
            txt.configure(state='disabled')
            txt.pack(side='left', fill='x', expand=True)
            if lines > 4:
                txt.bind('<MouseWheel>', lambda e, w=txt: (w.yview_scroll(-int(e.delta / 120), 'units'), 'break')[1])
        def accept():
            current = {i for i, box in boxes.items() if box.get()}
            if current and current >= required and not cancelled():
                selected.update(current)
                root.quit()
        submit = ttk.Button(footer, text='确认提交勾选项', command=accept, state='disabled')
        submit.pack(side='right')
        ttk.Button(footer, text='取消', command=root.quit).pack(side='right', padx=10)
        def refresh(*_):
            current = {i for i, box in boxes.items() if box.get()}
            submit.configure(state='normal' if current and current >= required else 'disabled')
        for box in boxes.values():
            box.trace_add('write', refresh)
        def poll():
            if cancelled():
                root.quit()
            else:
                root.after(150, poll)
        root.protocol('WM_DELETE_WINDOW', root.quit)
        root.bind('<Escape>', lambda _: root.quit())
        root.after(42000, root.quit)
        root.after(150, poll)
        root.mainloop()
        return selected if not cancelled() else set()
    except Exception:
        return set()
    finally:
        if root is not None:
            try:
                root.destroy()
            except Exception:
                pass
