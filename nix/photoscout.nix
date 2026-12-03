# NixOS module for PhotoScout.
#
# Runs the published app and crawler images as Podman containers, with a
# headless Chromium from nixpkgs for the Facebook reader. It is deliberately
# small: named volumes hold the data, host networking lets the containers talk
# to each other and to Chromium on loopback, and every credential is passed in
# through the environment or an EnvironmentFile.
#
# Import it from configuration.nix:
#
#   imports = [ ./nix/photoscout.nix ];
#   services.photoscout = {
#     enable = true;
#     publicUrl = "https://photoscout.example";
#     adminIds = "discord:1234";
#     environmentFile = "/etc/photoscout.env";
#   };
#
{ config, lib, pkgs, ... }:
let
  cfg = config.services.photoscout;
  crawlerPort = cfg.crawler.port;
  chromiumPort = cfg.chromium.port;
  publicUrl = if cfg.publicUrl == "" then "http://localhost:${toString cfg.port}" else cfg.publicUrl;
  chromiumArgs = [
    "--headless=new"
    "--remote-debugging-address=127.0.0.1"
    "--remote-debugging-port=${toString chromiumPort}"
    "--user-data-dir=%S/photoscout-chromium"
    "--disable-dev-shm-usage"
    "--disable-blink-features=AutomationControlled"
    "--disable-features=Translate,AutomationControlled"
    "--disable-infobars"
    "--disable-background-networking"
    "--disable-sync"
    "--no-first-run"
    "--no-default-browser-check"
    "--mute-audio"
    "--window-size=1920,1080"
    "about:blank"
  ] ++ lib.optional (!cfg.chromium.sandbox) "--no-sandbox";
in
{
  options.services.photoscout = {
    enable = lib.mkEnableOption "PhotoScout";

    port = lib.mkOption {
      type = lib.types.port;
      default = 3003;
      description = "Port the PhotoScout API and built web app listen on.";
    };

    publicUrl = lib.mkOption {
      type = lib.types.str;
      default = "";
      example = "https://photoscout.example";
      description = ''
        Address people reach the app at, with no trailing slash. Sign-in
        redirects and write-origin checks use it. Empty means
        http://localhost:<port>.
      '';
    };

    adminIds = lib.mkOption {
      type = lib.types.str;
      default = "";
      example = "google:1234,discord:5678";
      description = "Comma-separated provider:id accounts that become admins on their next sign-in.";
    };

    environment = lib.mkOption {
      type = lib.types.attrsOf lib.types.str;
      default = { };
      example = {
        PUBLIC_READS = "1";
        TZ = "Australia/Sydney";
      };
      description = "Extra environment variables for the app container. Overrides the module defaults.";
    };

    environmentFile = lib.mkOption {
      type = lib.types.nullOr lib.types.path;
      default = null;
      example = "/etc/photoscout.env";
      description = ''
        Optional file of KEY=value lines read by both containers. Use it for
        client secrets and API keys rather than putting them in the Nix store.
        The Facebook cookie is set in Settings → Events → Sources, not here.
      '';
    };

    openFirewall = lib.mkOption {
      type = lib.types.bool;
      default = false;
      description = "Open the PhotoScout port in the NixOS firewall.";
    };

    image = lib.mkOption {
      type = lib.types.str;
      default = "ghcr.io/kapsikkum/photoscout:latest";
      description = "App container image.";
    };

    dataVolume = lib.mkOption {
      type = lib.types.str;
      default = "photoscout-data";
      description = "Named Podman volume for the app database and photos.";
    };

    crawler = {
      enable = lib.mkOption {
        type = lib.types.bool;
        default = true;
        description = "Run the event crawler container.";
      };
      image = lib.mkOption {
        type = lib.types.str;
        default = "ghcr.io/kapsikkum/photoscout-crawler:latest";
        description = "Crawler container image.";
      };
      port = lib.mkOption {
        type = lib.types.port;
        default = 3002;
        description = "Loopback port the crawler listens on.";
      };
      dataVolume = lib.mkOption {
        type = lib.types.str;
        default = "photoscout-crawler-data";
        description = "Named Podman volume for the crawler frontier.";
      };
    };

    chromium = {
      enable = lib.mkOption {
        type = lib.types.bool;
        default = true;
        description = ''
          Run a headless Chromium for the Facebook reader. Turn it off when
          pointing FACEBOOK_CDP_URL at a browser elsewhere.
        '';
      };
      port = lib.mkOption {
        type = lib.types.port;
        default = 9222;
        description = "Loopback DevTools port for Chromium.";
      };
      sandbox = lib.mkOption {
        type = lib.types.bool;
        default = true;
        description = ''
          Keep Chromium's own sandbox. Turn this off only if the kernel does not
          allow the user namespaces it needs; the service is loopback-only.
        '';
      };
    };
  };

  config = lib.mkIf cfg.enable (lib.mkMerge [
    {
      virtualisation.oci-containers.backend = lib.mkDefault "podman";

      virtualisation.oci-containers.containers = {
        photoscout = {
          image = cfg.image;
          # Host networking keeps the app, crawler and Chromium on one loopback
          # without a Podman network or published container ports.
          extraOptions = [ "--network=host" ];
          volumes = [ "${cfg.dataVolume}:/app/data" ];
          environment = {
            API_PORT = toString cfg.port;
            PUBLIC_URL = publicUrl;
            ADMIN_IDS = cfg.adminIds;
            CRAWLER_URL = "http://127.0.0.1:${toString crawlerPort}";
            FACEBOOK_CDP_URL = "http://127.0.0.1:${toString chromiumPort}";
            TZ = "Australia/Sydney";
          } // cfg.environment;
          environmentFiles = lib.optional (cfg.environmentFile != null) cfg.environmentFile;
        };
      } // lib.optionalAttrs cfg.crawler.enable {
        photoscout-crawler = {
          image = cfg.crawler.image;
          extraOptions = [ "--network=host" ];
          volumes = [ "${cfg.crawler.dataVolume}:/app/data" ];
          environment = {
            CRAWLER_PORT = toString cfg.crawler.port;
            CRAWLER_DATA = "/app/data";
            CRAWLER_ENABLED = "true";
            CRAWLER_RESPECT_ROBOTS = "false";
            CRAWLER_MAX_PAGES = "300";
            CRAWLER_MAX_DEPTH = "3";
            CRAWLER_HOST_DELAY_MS = "1500";
            CRAWLER_INTERVAL_MIN = "30";
            TZ = "Australia/Sydney";
          };
          environmentFiles = lib.optional (cfg.environmentFile != null) cfg.environmentFile;
        };
      };

      networking.firewall.allowedTCPPorts = lib.optional cfg.openFirewall cfg.port;
    }

    (lib.mkIf cfg.chromium.enable {
      systemd.services.photoscout-chromium = {
        description = "Headless Chromium for PhotoScout's Facebook reader";
        wantedBy = [ "multi-user.target" ];
        after = [ "network.target" ];
        wants = [ "network.target" ];
        serviceConfig = {
          DynamicUser = true;
          StateDirectory = "photoscout-chromium";
          Environment = "HOME=%S/photoscout-chromium";
          ExecStart = "${lib.getExe pkgs.chromium} ${lib.escapeShellArgs chromiumArgs}";
          Restart = "always";
          RestartSec = 3;
          LimitNOFILE = 65536;
        };
      };
    })
  ]);
}
