import {createRoot} from "react-dom/client";
import {ConfigProvider, theme} from "antd";
import {BrowserRouter} from "react-router-dom";
import RelayPage from "../web/RelayPage";
import "../web/style.css";

createRoot(document.getElementById("app")).render(
	<ConfigProvider theme={{algorithm: theme.darkAlgorithm, token: {motion: false, fontFamily: "Arial"}}}>
		<BrowserRouter><RelayPage /></BrowserRouter>
	</ConfigProvider>,
);
