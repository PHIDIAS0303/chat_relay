import {createRoot} from "react-dom/client";
import {ConfigProvider, Menu, theme} from "antd";
import {BrowserRouter, Link, Route, Routes, useNavigate} from "react-router-dom";
import RelayPage from "../web/RelayPage";
import {LoggerContext} from "../web/LoggerContext";
import "../web/style.css";

// SiteLayout wraps a link in a menu item whose own Enter handler also navigates.
function Sidebar() {
	const navigate = useNavigate();
	const key = "/instances";
	const label = <Link to={key} onClick={event => event.stopPropagation()}>Instances</Link>;
	return <Menu mode="inline" onClick={() => navigate(key)} items={[{key, label}]} />;
}

createRoot(document.getElementById("app")).render(
	<ConfigProvider theme={{algorithm: theme.darkAlgorithm, token: {
		motion: location.search.includes("motion=on"), fontFamily: "Arial",
	}}}>
		<BrowserRouter>
			{location.search.includes("commands-sidebar") && <Sidebar />}
			<LoggerContext.Provider value={console}>
				<Routes>
					<Route path="/instances" element={<Link to="/">Chat Relay</Link>} />
					<Route path="*" element={<RelayPage />} />
				</Routes>
			</LoggerContext.Provider>
		</BrowserRouter>
	</ConfigProvider>,
);
