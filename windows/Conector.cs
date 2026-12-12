using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Net;
using System.Security.Cryptography;
using System.Threading;
using System.Windows.Forms;

internal static class Conector
{
    const string Site = "https://hilly-salmon-gnu-49.hostingersite.com";
    const string Panel = Site + "/web/";
    const string Address = "127.0.0.1:8766";
    const string Title = "Conector USB Epson";

    [STAThread]
    static void Main(string[] args)
    {
        bool test = args.Length == 1 && args[0] == "--test";
        if (args.Length != 0 && !test) return;
        Application.EnableVisualStyles();
        try
        {
            using (var mutex = new Mutex(false, @"Local\ZeroCotador.EpsonUSB"))
            {
                if (!mutex.WaitOne(0))
                {
                    if (test) Environment.ExitCode = 2;
                    else Process.Start("http://" + Address + "/");
                    return;
                }
                var root = Path.Combine(Path.GetTempPath(), "EpsonUSB-" + Guid.NewGuid().ToString("N"));
                Directory.CreateDirectory(root);
                try
                {
                    using (var data = Assembly.GetExecutingAssembly().GetManifestResourceStream("portable.zip"))
                    using (var archive = new ZipArchive(data, ZipArchiveMode.Read))
                        archive.ExtractToDirectory(root);
                    Run(root, test);
                }
                finally { Directory.Delete(root, true); }
            }
        }
        catch (Exception error)
        {
            Environment.ExitCode = 1;
            if (!test) MessageBox.Show(error.Message, Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    static bool Ready(string token)
    {
        var request = WebRequest.CreateHttp("http://" + Address + "/api/session");
        request.Proxy = null;
        request.AllowAutoRedirect = false;
        request.Timeout = 500;
        request.Headers["Origin"] = Site;
        request.Headers["X-Local-Token"] = token;
        try
        {
            using (var response = (HttpWebResponse)request.GetResponse())
                return response.StatusCode == HttpStatusCode.OK &&
                    response.Headers["Access-Control-Allow-Origin"] == Site;
        }
        catch (WebException error)
        {
            if (error.Response != null) error.Response.Close();
            return false;
        }
    }

    static void Run(string root, bool test)
    {
        var state = Path.Combine(root, "state");
        var secret = new byte[32];
        using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(secret);
        var token = Convert.ToBase64String(secret).TrimEnd('=').Replace('+', '-').Replace('/', '_');
        var start = new ProcessStartInfo
        {
            FileName = Path.Combine(root, @"runtime\php.exe"),
            WorkingDirectory = Path.Combine(root, "runtime"),
            Arguments = @"-n -d extension_dir=ext -d extension=ffi -d ffi.enable=1 -d display_errors=0 -S "
                + Address + @" -t ..\conector ..\conector\router.php",
            UseShellExecute = false,
            CreateNoWindow = true
        };
        start.EnvironmentVariables["EPSON_PHP_STATE"] = state;
        start.EnvironmentVariables["EPSON_PHP_ORIGIN"] = Site;
        start.EnvironmentVariables["EPSON_PANEL_URL"] = Panel;
        start.EnvironmentVariables["EPSON_PHP_TOKEN"] = token;
        Directory.CreateDirectory(state);
        try
        {
            using (var server = Process.Start(start))
            using (var tray = new NotifyIcon())
            using (var menu = new ContextMenu())
            using (var timer = new System.Windows.Forms.Timer())
            {
                try
                {
                    for (int attempt = 0; attempt < 30; attempt++)
                    {
                        Thread.Sleep(100);
                        if (server.HasExited || attempt == 29)
                            throw new IOException("Confira se a porta 8766 já está em uso e feche o conector anterior.");
                        if (Ready(token)) break;
                    }
                    if (test) return;
                    var url = Panel + "#conector=" + token;
                    menu.MenuItems.Add("Abrir painel", (s, e) => Process.Start(url));
                    menu.MenuItems.Add("Encerrar", (s, e) => {
                        using (var file = new FileStream(Path.Combine(state, "usb.lock"), FileMode.OpenOrCreate,
                            FileAccess.ReadWrite, FileShare.ReadWrite))
                        {
                            try { file.Lock(0, 1); }
                            catch (IOException) { MessageBox.Show("Aguarde a operação USB terminar.", Title); return; }
                            if (!server.HasExited) server.Kill();
                        }
                        Application.ExitThread();
                    });
                    tray.Text = Title;
                    tray.Icon = SystemIcons.Application;
                    tray.ContextMenu = menu;
                    tray.DoubleClick += (s, e) => Process.Start(url);
                    tray.Visible = true;
                    timer.Interval = 2000;
                    timer.Tick += (s, e) => { if (server.HasExited) Application.ExitThread(); };
                    timer.Start();
                    Process.Start(url);
                    Application.Run();
                }
                finally
                {
                    tray.Visible = false;
                    if (!server.HasExited) server.Kill();
                    server.WaitForExit();
                }
            }
        }
        finally
        {
            foreach (var path in Directory.GetFiles(state, "*.json")) File.Delete(path);
            File.Delete(Path.Combine(state, "usb.lock"));
            Directory.Delete(state);
        }
    }
}
