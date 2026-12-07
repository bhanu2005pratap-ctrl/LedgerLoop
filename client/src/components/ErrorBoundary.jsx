import { Component } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error, info) {
    // Replace with a monitored error-reporting service before production launch.
    console.error('LedgerLoop UI error:', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <main className="error-boundary-screen">
          <div className="error-boundary-card">
            <div className="error-boundary-icon"><AlertTriangle size={23} /></div>
            <span className="eyebrow">SOMETHING WENT OFF TRACK</span>
            <h1>That page hit a snag.</h1>
            <p>Your financial records haven’t been changed by this screen error. Reload the app and try again.</p>
            <button className="button button-primary" onClick={() => window.location.reload()}><RefreshCw size={16} /> Reload application</button>
          </div>
        </main>
      );
    }
    return this.props.children;
  }
}
