// Stepchess Auto-Solver — установщик расширения для Chromium-браузеров.
// Компилируется встроенным в Windows csc.exe (.NET Framework 4.x), C# 5.
//
// Режимы:
//   (без аргументов)            — мастер установки (GUI)
//   --silent [--browser=chrome] — тихая установка (адрес страницы расширений в буфер)
//   --uninstall                 — удалить файлы и запись в «Установка и удаление программ»
//   --detect                    — напечатать найденные браузеры (для тестов)
//
// Почему нельзя «просто открыть chrome://extensions»: Chrome/Edge игнорируют
// chrome://-адреса, переданные в командной строке (проверено: открывается newtab).
// Поэтому установщик копирует адрес в буфер обмена, открывает браузер и папку,
// а пользователь делает два клика: вставить адрес, загрузить распакованное.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Microsoft.Win32;

static class Program
{
    public const string AppName = "Stepchess Auto-Solver";
    public const string AppVersion = "0.2.2";

    // само расширение: <профиль пользователя>\StepchessAutoSolver (manifest.json прямо в папке).
    // Путь считается на КАЖДОЙ машине из Environment.SpecialFolder.UserProfile —
    // на другом компьютере (другое имя, кириллица, пробелы, профиль на другом диске)
    // подставится его собственный путь.
    private static string _extDir;

    public static string DefaultExtDir
    {
        get
        {
            return Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                "StepchessAutoSolver");
        }
    }

    public static string ExtDir
    {
        get
        {
            if (_extDir == null) _extDir = DefaultExtDir;
            return _extDir;
        }
    }

    // служебная папка (копия установщика для удаления)
    public static string BaseDir
    {
        get
        {
            return Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "StepchessAutoSolver");
        }
    }

    public static string SelfExe { get { return Assembly.GetExecutingAssembly().Location; } }
    public static string InstalledExe { get { return Path.Combine(BaseDir, "StepchessAutoSetup.exe"); } }

    [DllImport("kernel32.dll")]
    private static extern bool AttachConsole(int dwProcessId);

    [DllImport("kernel32.dll")]
    private static extern bool AllocConsole();

    [STAThread]
    static int Main(string[] args)
    {
        bool silent = HasArg(args, "--silent");
        bool uninstall = HasArg(args, "--uninstall");
        bool detect = HasArg(args, "--detect");

        if (silent || uninstall || detect)
        {
            if (!AttachConsole(-1)) AllocConsole();
        }

        try
        {
            if (uninstall) return DoUninstall();
            if (detect) return DoDetect();

            List<BrowserInfo> found = BrowserInfo.DetectAll();

            if (silent)
            {
                string want = GetArgValue(args, "--browser");
                BrowserInfo target = null;
                if (want != null)
                {
                    foreach (BrowserInfo b in found)
                    {
                        if (string.Equals(b.Key, want, StringComparison.OrdinalIgnoreCase))
                        {
                            target = b;
                            break;
                        }
                    }
                }
                else if (found.Count > 0)
                {
                    target = found[0];
                }

                InstallFiles();
                Console.WriteLine("installed=" + ExtDir);
                Console.WriteLine("uninstall=\"" + InstalledExe + "\" --uninstall");

                if (target != null)
                {
                    Console.WriteLine("browser=" + target.Key + " (" + target.Name + ")");
                    Console.WriteLine("url=" + target.Url);
                    try { Clipboard.SetText(target.Url); Console.WriteLine("clipboard=ok"); }
                    catch (Exception) { Console.WriteLine("clipboard=fail"); }
                    if (!HasArg(args, "--no-open")) OpenBrowser(target);
                }
                else
                {
                    Console.WriteLine("browser=none");
                }
                return 0;
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new SetupForm(found));
            return 0;
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine("error: " + ex.Message);
            if (!silent && !detect && !uninstall)
            {
                MessageBox.Show(ex.Message, AppName, MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            return 1;
        }
    }

    static bool HasArg(string[] args, string name)
    {
        foreach (string a in args)
        {
            if (string.Equals(a, name, StringComparison.OrdinalIgnoreCase)) return true;
        }
        return false;
    }

    static string GetArgValue(string[] args, string name)
    {
        foreach (string a in args)
        {
            if (a.StartsWith(name + "=", StringComparison.OrdinalIgnoreCase))
            {
                return a.Substring(name.Length + 1).Trim('"');
            }
        }
        return null;
    }

    // --------------------------------------------------------------- install

    public static void InstallFiles()
    {
        try
        {
            ExtractTo(ExtDir);
        }
        catch (Exception)
        {
            // защищённый/перенаправленный профиль — уходим в служебную папку
            string fallback = Path.Combine(BaseDir, "extension");
            ExtractTo(fallback);
            _extDir = fallback;
        }

        Directory.CreateDirectory(BaseDir);
        try { File.Copy(SelfExe, InstalledExe, true); } catch (Exception) { }
        WriteUninstallEntry();
    }

    static void ExtractTo(string dir)
    {
        if (Directory.Exists(dir))
        {
            try { Directory.Delete(dir, true); } catch (Exception) { }
        }
        Directory.CreateDirectory(dir);

        Assembly asm = Assembly.GetExecutingAssembly();
        using (Stream s = asm.GetManifestResourceStream("payload.zip"))
        {
            if (s == null) throw new InvalidOperationException("payload.zip не найден в установщике");
            using (ZipArchive zip = new ZipArchive(s, ZipArchiveMode.Read))
            {
                foreach (ZipArchiveEntry e in zip.Entries)
                {
                    if (e.FullName.EndsWith("/")) continue;
                    string rel = e.FullName.Replace('/', Path.DirectorySeparatorChar);
                    string dest = Path.Combine(dir, rel);
                    string sub = Path.GetDirectoryName(dest);
                    if (!string.IsNullOrEmpty(sub)) Directory.CreateDirectory(sub);
                    using (Stream src = e.Open())
                    {
                        using (FileStream dst = File.Create(dest)) src.CopyTo(dst);
                    }
                }
            }
        }

        if (!File.Exists(Path.Combine(dir, "manifest.json")))
        {
            throw new InvalidOperationException("после распаковки нет manifest.json");
        }
    }

    static void WriteUninstallEntry()
    {
        using (RegistryKey k = Registry.CurrentUser.CreateSubKey(
            @"Software\Microsoft\Windows\CurrentVersion\Uninstall\StepchessAutoSolver"))
        {
            if (k == null) return;
            k.SetValue("DisplayName", AppName + " (расширение для браузера)");
            k.SetValue("DisplayVersion", AppVersion);
            k.SetValue("Publisher", "Totostos30");
            k.SetValue("InstallLocation", ExtDir);
            k.SetValue("DisplayIcon", InstalledExe);
            k.SetValue("UninstallString", "\"" + InstalledExe + "\" --uninstall");
            k.SetValue("NoModify", 1, RegistryValueKind.DWord);
            k.SetValue("NoRepair", 1, RegistryValueKind.DWord);
        }
    }

    public static int DoUninstall()
    {
        try
        {
            Registry.CurrentUser.DeleteSubKeyTree(
                @"Software\Microsoft\Windows\CurrentVersion\Uninstall\StepchessAutoSolver", false);
        }
        catch (Exception) { }

        int rc = 0;
        RemoveDir(ExtDir);
        RemoveDir(BaseDir, true);
        Console.WriteLine("removed=" + ExtDir);
        Console.WriteLine("removed=" + BaseDir);
        return rc;
    }

    static void RemoveDir(string dir) { RemoveDir(dir, false); }

    static void RemoveDir(string dir, bool selfCopy)
    {
        try
        {
            if (!Directory.Exists(dir)) return;
            try { Directory.Delete(dir, true); return; } catch (Exception) { }
            foreach (string f in Directory.GetFiles(dir, "*", SearchOption.AllDirectories))
            {
                try { File.Delete(f); } catch (Exception) { }
            }
            if (selfCopy)
            {
                string cleanup = "/c ping 127.0.0.1 -n 2 > nul & rmdir /s /q \"" + dir + "\"";
                ProcessStartInfo psi = new ProcessStartInfo("cmd.exe", cleanup);
                psi.WindowStyle = ProcessWindowStyle.Hidden;
                Process.Start(psi);
            }
            else
            {
                try { Directory.Delete(dir, true); } catch (Exception) { }
            }
        }
        catch (Exception) { }
    }

    public static int DoDetect()
    {
        List<BrowserInfo> all = BrowserInfo.DetectAll();
        Console.WriteLine("found=" + all.Count);
        foreach (BrowserInfo b in all)
        {
            Console.WriteLine(b.Key + "|" + b.Name + "|" + b.Path + "|" + b.Url);
        }
        return 0;
    }

    public static void OpenBrowser(BrowserInfo b)
    {
        try
        {
            Process.Start(new ProcessStartInfo(b.Path, ""));
        }
        catch (Exception) { }
    }

    public static void OpenFolder()
    {
        try { Process.Start("explorer.exe", "\"" + ExtDir + "\""); } catch (Exception) { }
    }
}

// ---------------------------------------------------------------------------
// Поиск браузеров
// ---------------------------------------------------------------------------
class BrowserInfo
{
    public string Key;
    public string Name;
    public string Path;
    public string Url;
    public int Major;

    public BrowserInfo(string key, string name, string path, string url)
    {
        Key = key; Name = name; Path = path; Url = url;
        Major = MajorVersion(path);
    }

    // Версия браузера: расширению нужен Chromium 111+ (content script в world:MAIN).
    public static int MajorVersion(string path)
    {
        try
        {
            FileVersionInfo v = FileVersionInfo.GetVersionInfo(path);
            string s = v.FileVersion;
            if (string.IsNullOrEmpty(s)) s = v.ProductVersion;
            if (string.IsNullOrEmpty(s)) return 0;
            int dot = s.IndexOf('.');
            if (dot < 0) dot = s.Length;
            int major;
            if (int.TryParse(s.Substring(0, dot), out major)) return major;
        }
        catch (Exception) { }
        return 0;
    }

    static string Local(string rel)
    {
        return System.IO.Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), rel);
    }

    static string Pf86(string rel)
    {
        string p = Environment.GetEnvironmentVariable("ProgramFiles(x86)");
        if (string.IsNullOrEmpty(p)) p = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
        return System.IO.Path.Combine(p, rel);
    }

    static string Pf(string rel)
    {
        string p = Environment.GetEnvironmentVariable("ProgramFiles");
        if (string.IsNullOrEmpty(p)) p = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        return System.IO.Path.Combine(p, rel);
    }

    static string AppPath(string exeName)
    {
        string rel = @"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\" + exeName;
        RegistryKey[] hives = new RegistryKey[] { Registry.CurrentUser, Registry.LocalMachine };
        foreach (RegistryKey hive in hives)
        {
            try
            {
                using (RegistryKey k = hive.OpenSubKey(rel))
                {
                    if (k == null) continue;
                    string v = k.GetValue(null) as string;
                    if (!string.IsNullOrEmpty(v))
                    {
                        v = v.Trim('"');
                        if (File.Exists(v)) return v;
                    }
                }
            }
            catch (Exception) { }
        }
        return null;
    }

    static string FirstExisting(params string[] candidates)
    {
        foreach (string c in candidates)
        {
            if (!string.IsNullOrEmpty(c) && File.Exists(c)) return c;
        }
        return null;
    }

    public static List<BrowserInfo> DetectAll()
    {
        List<BrowserInfo> list = new List<BrowserInfo>();

        string chrome = FirstExisting(
            Local(@"Google\Chrome\Application\chrome.exe"),
            Pf86(@"Google\Chrome\Application\chrome.exe"),
            Pf(@"Google\Chrome\Application\chrome.exe"),
            AppPath("chrome.exe"));
        if (chrome != null) list.Add(new BrowserInfo("chrome", "Google Chrome", chrome, "chrome://extensions"));

        string edge = FirstExisting(
            Pf86(@"Microsoft\Edge\Application\msedge.exe"),
            Pf(@"Microsoft\Edge\Application\msedge.exe"),
            Local(@"Microsoft\Edge\Application\msedge.exe"),
            AppPath("msedge.exe"));
        if (edge != null) list.Add(new BrowserInfo("edge", "Microsoft Edge", edge, "edge://extensions"));

        string yandex = FirstExisting(
            Local(@"Yandex\YandexBrowser\Application\browser.exe"),
            Pf86(@"Yandex\YandexBrowser\Application\browser.exe"),
            Pf(@"Yandex\YandexBrowser\Application\browser.exe"),
            AppPath("browser.exe"));
        if (yandex != null) list.Add(new BrowserInfo("yandex", "Яндекс Браузер", yandex, "browser://extensions"));

        string opera = FirstExisting(
            Local(@"Programs\Opera\opera.exe"),
            Local(@"Programs\Opera GX\opera.exe"),
            Pf(@"Opera\opera.exe"),
            AppPath("opera.exe"));
        if (opera != null) list.Add(new BrowserInfo("opera", "Opera", opera, "opera://extensions"));

        string vivaldi = FirstExisting(
            Local(@"Vivaldi\Application\vivaldi.exe"),
            Pf(@"Vivaldi\Application\vivaldi.exe"),
            AppPath("vivaldi.exe"));
        if (vivaldi != null) list.Add(new BrowserInfo("vivaldi", "Vivaldi", vivaldi, "vivaldi://extensions"));

        string brave = FirstExisting(
            Pf(@"BraveSoftware\Brave-Browser\Application\brave.exe"),
            Pf86(@"BraveSoftware\Brave-Browser\Application\brave.exe"),
            Local(@"BraveSoftware\Brave-Browser\Application\brave.exe"),
            AppPath("brave.exe"));
        if (brave != null) list.Add(new BrowserInfo("brave", "Brave", brave, "brave://extensions"));

        string chromium = FirstExisting(
            Pf(@"Chromium\Application\chrome.exe"),
            Local(@"Chromium\Application\chrome.exe"));
        if (chromium != null) list.Add(new BrowserInfo("chromium", "Chromium", chromium, "chrome://extensions"));

        return list;
    }
}

// ---------------------------------------------------------------------------
// Мастер установки: два экрана, минимум текста и кнопок
// ---------------------------------------------------------------------------
class SetupForm : Form
{
    private const int HeaderH = 60;
    private const int W = 580;
    private const int H = 360;

    private List<BrowserInfo> _found;
    private List<RadioButton> _radios = new List<RadioButton>();
    private Panel _stepInstall;
    private Panel _stepDone;
    private Label _doneUrl;
    private TextBox _doneDir;
    private Label _warn;

    public SetupForm(List<BrowserInfo> found)
    {
        _found = found;

        Text = Program.AppName;
        ClientSize = new Size(W, H);
        StartPosition = FormStartPosition.CenterScreen;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        MinimizeBox = false;
        Font = new Font("Segoe UI", 10f);
        BackColor = Color.White;

        Controls.Add(BuildHeader());
        _stepInstall = BuildInstallStep();
        _stepDone = BuildDoneStep();
        Controls.Add(_stepInstall);
        Controls.Add(_stepDone);
        _stepDone.Visible = false;
    }

    Control BuildHeader()
    {
        Panel head = new Panel();
        head.SetBounds(0, 0, W, HeaderH);
        head.BackColor = Color.FromArgb(28, 33, 40);

        Label title = new Label();
        title.Text = "Stepchess Auto-Solver";
        title.ForeColor = Color.White;
        title.Font = new Font("Segoe UI", 14f, FontStyle.Bold);
        title.AutoSize = true;
        title.Location = new Point(16, 15);
        head.Controls.Add(title);

        return head;
    }

    Panel BuildInstallStep()
    {
        Panel p = new Panel();
        p.SetBounds(0, HeaderH, W, H - HeaderH);

        Label ask = new Label();
        ask.Text = "В каком браузере будете решать задачи?";
        ask.Font = new Font("Segoe UI", 11f, FontStyle.Bold);
        ask.AutoSize = true;
        ask.Location = new Point(16, 12);
        p.Controls.Add(ask);

        FlowLayoutPanel list = new FlowLayoutPanel();
        list.SetBounds(16, 42, 548, 150);
        list.FlowDirection = FlowDirection.TopDown;
        list.WrapContents = false;
        list.AutoScroll = true;
        list.Padding = new Padding(8);
        list.BorderStyle = BorderStyle.FixedSingle;
        p.Controls.Add(list);

        if (_found.Count == 0)
        {
            Label none = new Label();
            none.Text = "Браузер не найден. Всё равно нажмите «Установить»\r\n" +
                        "и откройте браузер сами.";
            none.AutoSize = true;
            list.Controls.Add(none);
        }
        else
        {
            for (int i = 0; i < _found.Count; i++)
            {
                RadioButton rb = new RadioButton();
                rb.Text = _found[i].Name;
                rb.AutoSize = true;
                rb.Tag = _found[i];
                rb.Checked = (i == 0);
                rb.Margin = new Padding(2, 6, 2, 6);
                _radios.Add(rb);
                list.Controls.Add(rb);
            }
        }

        Button install = new Button();
        install.Text = "Установить";
        install.SetBounds(16, 208, 240, 48);
        install.BackColor = Color.FromArgb(35, 134, 54);
        install.ForeColor = Color.White;
        install.FlatStyle = FlatStyle.Flat;
        install.FlatAppearance.BorderSize = 0;
        install.Font = new Font("Segoe UI", 12f, FontStyle.Bold);
        install.Click += new EventHandler(OnInstallClick);
        p.Controls.Add(install);

        Button cancel = new Button();
        cancel.Text = "Отмена";
        cancel.SetBounds(272, 208, 110, 48);
        cancel.FlatStyle = FlatStyle.System;
        cancel.Click += new EventHandler(delegate(object s, EventArgs e) { Close(); });
        p.Controls.Add(cancel);

        return p;
    }

    Panel BuildDoneStep()
    {
        Panel p = new Panel();
        p.SetBounds(0, HeaderH, W, H - HeaderH);

        Label ok = new Label();
        ok.Text = "Готово. Осталось 3 шага в браузере:";
        ok.Font = new Font("Segoe UI", 11f, FontStyle.Bold);
        ok.AutoSize = true;
        ok.Location = new Point(16, 10);
        p.Controls.Add(ok);

        Label s1 = new Label();
        s1.Text = "1.  Нажмите Ctrl+V, потом Enter    (адрес страницы уже скопирован)";
        s1.AutoSize = true;
        s1.Font = new Font("Segoe UI", 10.5f);
        s1.Location = new Point(16, 40);
        p.Controls.Add(s1);

        Label s2 = new Label();
        s2.Text = "2.  Включите «Режим разработчика» (Developer mode) справа вверху";
        s2.AutoSize = true;
        s2.Font = new Font("Segoe UI", 10.5f);
        s2.Location = new Point(16, 66);
        p.Controls.Add(s2);

        Label s3 = new Label();
        s3.Text = "3.  «Загрузить распакованное» (Load unpacked) и выберите папку";
        s3.AutoSize = true;
        s3.Font = new Font("Segoe UI", 10.5f);
        s3.Location = new Point(16, 92);
        p.Controls.Add(s3);

        _doneUrl = new Label();
        _doneUrl.Text = "";
        _doneUrl.AutoSize = true;
        _doneUrl.ForeColor = Color.FromArgb(120, 125, 130);
        _doneUrl.Location = new Point(16, 122);
        p.Controls.Add(_doneUrl);

        Label dirLabel = new Label();
        dirLabel.Text = "Папка:";
        dirLabel.AutoSize = true;
        dirLabel.ForeColor = Color.FromArgb(120, 125, 130);
        dirLabel.Location = new Point(16, 148);
        p.Controls.Add(dirLabel);

        // путь — в поле только для чтения: видно целиком даже при длинном имени,
        // можно выделить и скопировать; путь всегда свой на каждой машине
        _doneDir = new TextBox();
        _doneDir.Text = Program.ExtDir;
        _doneDir.SetBounds(70, 146, 492, 24);
        _doneDir.ReadOnly = true;
        _doneDir.BorderStyle = BorderStyle.FixedSingle;
        _doneDir.Font = new Font("Consolas", 9f);
        _doneDir.BackColor = Color.White;
        p.Controls.Add(_doneDir);

        _warn = new Label();
        _warn.Text = "";
        _warn.AutoSize = true;
        _warn.ForeColor = Color.FromArgb(180, 60, 20);
        _warn.Font = new Font("Segoe UI", 9f, FontStyle.Bold);
        _warn.Location = new Point(16, 176);
        _warn.Visible = false;
        p.Controls.Add(_warn);

        Button folder = new Button();
        folder.Text = "Открыть папку";
        folder.SetBounds(16, 204, 170, 44);
        folder.Click += new EventHandler(delegate(object s, EventArgs e) { Program.OpenFolder(); });
        p.Controls.Add(folder);

        Button finish = new Button();
        finish.Text = "Готово";
        finish.SetBounds(198, 204, 130, 44);
        finish.FlatStyle = FlatStyle.System;
        finish.Click += new EventHandler(delegate(object s, EventArgs e) { Close(); });
        p.Controls.Add(finish);

        return p;
    }

    BrowserInfo Selected()
    {
        foreach (RadioButton rb in _radios)
        {
            if (rb.Checked) return (BrowserInfo)rb.Tag;
        }
        return null;
    }

    void OnInstallClick(object sender, EventArgs e)
    {
        try
        {
            Cursor = Cursors.WaitCursor;
            BrowserInfo b = Selected();
            Program.InstallFiles();

            // путь мог измениться (запасная папка) — показываем фактический
            _doneDir.Text = Program.ExtDir;

            // версию сверяем только у браузеров, где номер = версия Chromium
            // (у Яндекса/Opera/Vivaldi/Brave своя нумерация — их не проверяем)
            bool chromiumNumbering = b != null &&
                (b.Key == "chrome" || b.Key == "edge" || b.Key == "chromium");
            if (chromiumNumbering && b.Major > 0 && b.Major < 111)
            {
                _warn.Text = "Браузер версии " + b.Major + " — нужен 111 или новее. Обновите браузер.";
                _warn.Visible = true;
            }

            if (b != null)
            {
                try { Clipboard.SetText(b.Url); } catch (Exception) { }
                _doneUrl.Text = "Адрес для шага 1: " + b.Url;
                Program.OpenBrowser(b);
            }
            else
            {
                _doneUrl.Text = "Откройте браузер сами и введите адрес: chrome://extensions";
            }

            Program.OpenFolder();
            _stepInstall.Visible = false;
            _stepDone.Visible = true;
            _stepDone.BringToFront();
        }
        catch (Exception ex)
        {
            MessageBox.Show("Не удалось установить: " + ex.Message, Program.AppName,
                MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
        finally
        {
            Cursor = Cursors.Default;
        }
    }
}
