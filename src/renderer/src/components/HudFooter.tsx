export function HudFooter(): React.JSX.Element {
  return (
    <footer className="command-footer">
      <span>
        <kbd>Drag</kbd> Deploy <b>/</b>
        <kbd>Scroll</kbd> Zoom <b>/</b>
        <kbd>Empty tile</kbd> Add project
      </span>
      <span>
        <kbd>Ctrl K</kbd> Commands <b>/</b> <kbd>Ctrl N</kbd> New mission
      </span>
      {typeof __APP_VERSION__ === 'string' && (
        <span className="footer-edition">MECHBAY · v{__APP_VERSION__}</span>
      )}
    </footer>
  )
}
