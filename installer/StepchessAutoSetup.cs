// Stepchess Auto-Solver — установщик расширения для Chromium-браузеров.
// Компилируется встроенным в Windows csc.exe (.NET Framework 4.x), C# 5.
//
// Режимы:
//   (без аргументов)            — мастер установки (GUI)
//   --silent [--browser=chrome] — тихая установка и запуск браузера
//   --uninstall                 — удалить файлы и запись в «Установка и удаление программ»
//   --detect                    — напечатать найденные браузеры (для тестов)
//
// Важно: Chrome/Edge НЕ позволяют ставить расширения в обход магазина.
// Установщик раскладывает распакованное расширение по постоянному пути и ведёт
// пользователя: страница расширений -> режим разработчика -> «Загрузить распакованное».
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
    public const string AppVersion = "0.1.1";

    public static string BaseDir
    {
        get
        {
            return Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "StepchessAutoSolver");
        }
    }

    public static string ExtDir { get { return Path.Combine(BaseDir, "extension"); } }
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
                bool noOpen = HasArg(args, "--no-open");
                if (target != null)
                {
                    Console.WriteLine("browser=" + target.Key + " (" + target.Name + ") " + target.Url);
                    if (!noOpen) OpenExtensionsPage(target);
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
        if (Directory.Exists(ExtDir))
        {
            try { Directory.Delete(ExtDir, true); } catch (Exception) { }
        }
        Directory.CreateDirectory(ExtDir);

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
                    string dest = Path.Combine(ExtDir, rel);
                    string dir = Path.GetDirectoryName(dest);
                    if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                    using (Stream src = e.Open())
                    {
                        using (FileStream dst = File.Create(dest)) src.CopyTo(dst);
                    }
                }
            }
        }

        if (!File.Exists(Path.Combine(ExtDir, "manifest.json")))
        {
            throw new InvalidOperationException("после распаковки нет manifest.json");
        }

        try { File.Copy(SelfExe, InstalledExe, true); } catch (Exception) { }
        WriteUninstallEntry();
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
            k.SetValue("InstallLocation", BaseDir);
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

        try
        {
            if (Directory.Exists(BaseDir))
            {
                try { Directory.Delete(BaseDir, true); }
                catch (Exception)
                {
                    try
                    {
                        foreach (string f in Directory.GetFiles(BaseDir, "*", SearchOption.AllDirectories))
                        {
                            try { File.Delete(f); } catch (Exception) { }
                        }
                        string cleanup = "/c ping 127.0.0.1 -n 2 > nul & rmdir /s /q \"" + BaseDir + "\"";
                        ProcessStartInfo psi = new ProcessStartInfo("cmd.exe", cleanup);
                        psi.WindowStyle = ProcessWindowStyle.Hidden;
                        Process.Start(psi);
                    }
                    catch (Exception) { }
                }
            }
            Console.WriteLine("removed=" + BaseDir);
            return 0;
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine("uninstall: " + ex.Message);
            return 1;
        }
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

    public static void OpenExtensionsPage(BrowserInfo b)
    {
        try
        {
            Process.Start(new ProcessStartInfo(b.Path, "\"" + b.Url + "\""));
        }
        catch (Exception ex)
        {
            MessageBox.Show("Не удалось запустить браузер:\r\n" + ex.Message, AppName,
                MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
    }

    public static void OpenFolder()
    {
        try { Process.Start("explorer.exe", "\"" + ExtDir + "\""); } catch (Exception) { }
    }

    public static void CopyPath()
    {
        try { Clipboard.SetText(ExtDir); } catch (Exception) { }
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

    public BrowserInfo(string key, string name, string path, string url)
    {
        Key = key; Name = name; Path = path; Url = url;
    }

    public override string ToString()
    {
        return Name + "  —  " + Path;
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
// Мастер установки
// ---------------------------------------------------------------------------
class SetupForm : Form
{
    private const int HeaderH = 74;
    private const int BodyY = 74;
    private const int W = 640;
    private const int H = 470;

    private List<BrowserInfo> _found;
    private List<RadioButton> _radios = new List<RadioButton>();
    private Panel _stepInstall;
    private Panel _stepDone;
    private Label _doneDir;
    private Label _doneBrowser;
    private Button _copyBtn;

    public SetupForm(List<BrowserInfo> found)
    {
        _found = found;

        Text = Program.AppName + " — установка расширения";
        ClientSize = new Size(W, H);
        StartPosition = FormStartPosition.CenterScreen;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        MinimizeBox = false;
        Font = new Font("Segoe UI", 9f);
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
        title.Font = new Font("Segoe UI", 15f, FontStyle.Bold);
        title.AutoSize = true;
        title.Location = new Point(18, 12);
        head.Controls.Add(title);

        Label sub = new Label();
        sub.Text = "Расширение для авторешения задач stepchess.ru · версия " + Program.AppVersion;
        sub.ForeColor = Color.FromArgb(180, 190, 200);
        sub.AutoSize = true;
        sub.Location = new Point(20, 44);
        head.Controls.Add(sub);

        return head;
    }

    Panel BuildInstallStep()
    {
        Panel p = new Panel();
        p.SetBounds(0, BodyY, W, H - BodyY);

        Label l1 = new Label();
        l1.Text = "1. Выберите браузер, в котором будет работать расширение:";
        l1.AutoSize = true;
        l1.Location = new Point(18, 14);
        p.Controls.Add(l1);

        FlowLayoutPanel list = new FlowLayoutPanel();
        list.SetBounds(18, 40, 600, 186);
        list.FlowDirection = FlowDirection.TopDown;
        list.WrapContents = false;
        list.AutoScroll = true;
        list.BorderStyle = BorderStyle.FixedSingle;
        list.Padding = new Padding(8);
        p.Controls.Add(list);

        if (_found.Count == 0)
        {
            Label none = new Label();
            none.Text = "Chromium-браузеры не найдены. Установите Chrome, Edge, Яндекс Браузер,\r\n" +
                        "Opera, Vivaldi или Brave и запустите установщик снова.";
            none.ForeColor = Color.FromArgb(180, 40, 40);
            none.AutoSize = true;
            list.Controls.Add(none);
        }
        else
        {
            for (int i = 0; i < _found.Count; i++)
            {
                BrowserInfo b = _found[i];

                RadioButton rb = new RadioButton();
                rb.Text = b.Name;
                rb.AutoSize = true;
                rb.Tag = b;
                rb.Checked = (i == 0);
                rb.Margin = new Padding(2, 5, 2, 1);
                _radios.Add(rb);
                list.Controls.Add(rb);

                Label pathLabel = new Label();
                pathLabel.Text = "      " + b.Path;
                pathLabel.ForeColor = Color.FromArgb(120, 125, 130);
                pathLabel.AutoSize = true;
                pathLabel.Font = new Font("Consolas", 8f);
                pathLabel.Margin = new Padding(2, 0, 2, 8);
                list.Controls.Add(pathLabel);
            }
        }

        Label l2 = new Label();
        l2.Text = "2. Нажмите «Установить» — расширение распакуется в профиль пользователя,\r\n" +
                  "    откроется страница расширений выбранного браузера и папка расширения.";
        l2.AutoSize = true;
        l2.Location = new Point(18, 238);
        p.Controls.Add(l2);

        Label warn = new Label();
        warn.Text = "Chrome и Edge не разрешают ставить расширения полностью автоматически:\r\n" +
                    "останется включить «Режим разработчика» и нажать «Загрузить распакованное».";
        warn.ForeColor = Color.FromArgb(140, 100, 20);
        warn.AutoSize = true;
        warn.Location = new Point(18, 286);
        p.Controls.Add(warn);

        Button install = new Button();
        install.Text = "Установить и открыть браузер";
        install.SetBounds(18, 336, 250, 42);
        install.BackColor = Color.FromArgb(35, 134, 54);
        install.ForeColor = Color.White;
        install.FlatStyle = FlatStyle.Flat;
        install.FlatAppearance.BorderSize = 0;
        install.Font = new Font("Segoe UI", 10f, FontStyle.Bold);
        install.Enabled = _found.Count > 0;
        install.Click += new EventHandler(OnInstallClick);
        p.Controls.Add(install);

        Button close = new Button();
        close.Text = "Закрыть";
        close.SetBounds(280, 336, 110, 42);
        close.FlatStyle = FlatStyle.System;
        close.Click += new EventHandler(delegate(object s, EventArgs e) { Close(); });
        p.Controls.Add(close);

        return p;
    }

    Panel BuildDoneStep()
    {
        Panel p = new Panel();
        p.SetBounds(0, BodyY, W, H - BodyY);

        Label ok = new Label();
        ok.Text = "Готово: расширение распаковано";
        ok.Font = new Font("Segoe UI", 12f, FontStyle.Bold);
        ok.ForeColor = Color.FromArgb(26, 127, 55);
        ok.AutoSize = true;
        ok.Location = new Point(18, 14);
        p.Controls.Add(ok);

        Label dirLabel = new Label();
        dirLabel.Text = "Папка расширения (её нужно выбрать в браузере):";
        dirLabel.AutoSize = true;
        dirLabel.Location = new Point(18, 48);
        p.Controls.Add(dirLabel);

        _doneDir = new Label();
        _doneDir.Text = Program.ExtDir;
        _doneDir.SetBounds(18, 68, 596, 34);
        _doneDir.Font = new Font("Consolas", 8.5f);
        _doneDir.BorderStyle = BorderStyle.FixedSingle;
        _doneDir.Padding = new Padding(4);
        p.Controls.Add(_doneDir);

        _doneBrowser = new Label();
        _doneBrowser.Text = "";
        _doneBrowser.AutoSize = true;
        _doneBrowser.Location = new Point(18, 112);
        p.Controls.Add(_doneBrowser);

        Label steps = new Label();
        steps.Text =
            "Осталось два клика в браузере:\r\n\r\n" +
            "     1) включите переключатель «Режим разработчика» (Developer mode) справа вверху;\r\n" +
            "     2) нажмите «Загрузить распакованное» (Load unpacked) и выберите папку выше.\r\n\r\n" +
            "Страница расширений уже открыта, папку можно открыть кнопкой ниже.";
        steps.AutoSize = true;
        steps.Location = new Point(18, 136);
        p.Controls.Add(steps);

        Button again = new Button();
        again.Text = "Открыть страницу расширений";
        again.SetBounds(18, 250, 230, 36);
        again.Click += new EventHandler(OnOpenPageAgain);
        p.Controls.Add(again);

        Button folder = new Button();
        folder.Text = "Открыть папку";
        folder.SetBounds(258, 250, 140, 36);
        folder.Click += new EventHandler(delegate(object s, EventArgs e) { Program.OpenFolder(); });
        p.Controls.Add(folder);

        _copyBtn = new Button();
        _copyBtn.Text = "Скопировать путь";
        _copyBtn.SetBounds(408, 250, 160, 36);
        _copyBtn.Click += new EventHandler(delegate(object s, EventArgs e)
        {
            Program.CopyPath();
            _copyBtn.Text = "Скопировано";
        });
        p.Controls.Add(_copyBtn);

        Button finish = new Button();
        finish.Text = "Закрыть";
        finish.SetBounds(18, 300, 120, 36);
        finish.FlatStyle = FlatStyle.System;
        finish.Click += new EventHandler(delegate(object s, EventArgs e) { Close(); });
        p.Controls.Add(finish);

        Label footer = new Label();
        footer.Text = "Удаление: «Параметры → Приложения» или \u0022" + Program.InstalledExe + "\u0022 --uninstall";
        footer.ForeColor = Color.FromArgb(120, 125, 130);
        footer.SetBounds(18, 352, 600, 20);
        p.Controls.Add(footer);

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
            Program.InstallFiles();
            BrowserInfo b = Selected();
            if (b != null)
            {
                _doneBrowser.Text = "Браузер: " + b.Name + "  →  " + b.Url;
                Program.OpenExtensionsPage(b);
            }
            else
            {
                _doneBrowser.Text = "Браузер не выбран — откройте страницу расширений вручную.";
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

    void OnOpenPageAgain(object sender, EventArgs e)
    {
        BrowserInfo b = Selected();
        if (b != null) Program.OpenExtensionsPage(b);
        else Program.OpenFolder();
    }
}
